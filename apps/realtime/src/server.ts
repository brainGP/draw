import http from "node:http";
import { randomUUID } from "node:crypto";
import { WebSocketServer, type WebSocket, type RawData } from "ws";
import { loadConfig, type Config } from "./config.ts";
import { createRedis, errInfo, log, type Redis } from "./redis.ts";
import { redisFingerprint, verifyGrant, verifyTicket, type Ticket } from "./ticket.ts";
import { parseSlice } from "./slice.ts";

/**
 * The realtime service (stage 2 spike): one WebSocket per person per room.
 *
 * - Who: a room ticket minted by Next.js, sent as a WebSocket subprotocol ("t.<ticket>")
 *   so it never appears in a URL or a proxy log. Checked and spent before the upgrade:
 *   a refused connection never becomes a socket.
 * - Where: each room has an owner instance (`<prefix>room:<id>:owner`, renewed while in
 *   use). On Fly, a connection that reaches another instance is sent to the owner with
 *   `fly-replay`. Off Fly (or if replay fails) rooms still work across instances through
 *   the Redis room channel, as in stage 1.
 * - What: JSON messages, validated; 16 KB a frame; a token bucket per socket.
 *   - `{t: "grant", g}`: a draw grant from Next.js (who may draw on which canvas, until
 *     when; the same rules as POST /live). Kept per socket until it expires.
 *   - `{t: "live", d}`: a slice of a stroke in progress. Accepted only for a canvas the
 *     socket holds a valid grant for, and published on the room's channel in the web app's
 *     bus format (apps/web/lib/realtime/bus.ts), so everyone in the room gets it through
 *     their existing room stream. The sender is the ticket's user, never a message field.
 *     Sent straight to the other sockets in the room on this machine that offered
 *     RECEIVE_PROTOCOL, to the people the grant's audience names; published only for
 *     someone else who has the room open and wasn't reached that way (`needsPublish`).
 *   - `{t: "ping", n}` → `{t: "pong", n}`.
 *   Refused slices and grants are answered with `{t: "refused", …}`; the browser then
 *   fetches a new grant or sends with POST /live.
 */

export const PROTOCOL = "dt.v1";
/**
 * Offered alongside PROTOCOL by a browser that takes strokes in progress over this socket
 * (`{t: "live", d}`). Older browsers don't offer it and get them through the room stream.
 */
export const RECEIVE_PROTOCOL = "rx.1";
const ROOM_PATH = /^\/rooms\/([a-f0-9]{24})$/;
const OWNER_TTL_MS = 15_000;
const OWNER_RENEW_MS = 5_000;
const MAX_PAYLOAD = 16 * 1024;
const RATE_PER_S = 30;
const RATE_BURST = 60;
const MAX_DROPPED = 200;
const MAX_SOCKETS_PER_USER = 5;
const DRAIN_MS = 10_000;
/** Below Cloudflare's 100 s idle cut; also how dead clients are found. */
const HEARTBEAT_MS = 30_000;
/** A connection that arrives while Redis is still connecting (just woken) waits this long. */
const REDIS_WAIT_MS = 5_000;
/** A line of counts this often while the instance is in use (and one when it stops). */
const STATS_EVERY_MS = 5 * 60_000;
/** Canvases a socket may hold grants for at once (side by side: one; games: a few). */
const MAX_GRANTS = 16;
/**
 * Who else has the room open (the site's presence set). While nobody needs a publish, it is
 * re-read every WATCHERS_REFRESH_MS and trusted for WATCHERS_TRUST_MS (a newcomer gets
 * previews within about that); while someone does, every WATCHERS_OTHERS_MS (publishing to
 * them is never wrong).
 */
const WATCHERS_REFRESH_MS = 1_000;
const WATCHERS_TRUST_MS = 1_500;
const WATCHERS_OTHERS_MS = 5_000;
/** A socket this far behind gets no previews (they're previews); this long behind, closed. */
const SLOW_BYTES = 1 << 20;
const SLOW_CLOSE_MS = 10_000;

const RELEASE = `if redis.call("GET", KEYS[1]) == ARGV[1] then return redis.call("DEL", KEYS[1]) end return 0`;
const RENEW = `if redis.call("GET", KEYS[1]) == ARGV[1] then return redis.call("PEXPIRE", KEYS[1], ARGV[2]) end return 0`;

type Client = {
  ws: WebSocket;
  alive: boolean;
  ticket: Ticket;
  tokens: number;
  last: number;
  dropped: number;
  /** Canvas id -> its draw grant: until when (ms), and who may see the strokes (null: unknown). */
  grants: Map<string, { exp: number; audience: Set<string> | null }>;
  /** Takes strokes in progress over this socket (offered RECEIVE_PROTOCOL). */
  listens: boolean;
  /** Since when it has been more than SLOW_BYTES behind (0: it isn't). */
  slowSince: number;
};
/** Users with the room open (null: not known yet or unreadable, so publish), read at `at`. */
type Watchers = { users: Set<string> | null; at: number; checking: boolean };
type Room = { clients: Set<Client>; owned: boolean; watchers: Watchers };

export type Stats = {
  accepted: number;
  refused: Record<string, number>;
  replayed: number;
  /** Slices published to the room channel. */
  relayed: number;
  /** Slices accepted but not published: nobody else had the room open, or all were here. */
  skipped: number;
  /** Slices sent to other sockets on this machine (one per socket reached). */
  local: number;
  dropped: number;
  /** Slices or grants refused (no grant, expired, malformed…), by reason. */
  rejected: Record<string, number>;
};

export type Server = {
  port: number;
  /** Sockets open now. */
  readonly open: number;
  machineId: string;
  stats: Stats;
  rooms: Map<string, Room>;
  /** SIGTERM path: ask clients to reconnect elsewhere, release rooms, close. */
  shutdown(): Promise<void>;
};

const send = (ws: WebSocket, msg: object) => {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
};

function refuse(
  socket: import("node:stream").Duplex,
  status: number,
  headers: Record<string, string> = {},
) {
  const text = http.STATUS_CODES[status] ?? "Error";
  const extra = Object.entries(headers)
    .map(([k, v]) => `${k}: ${v}\r\n`)
    .join("");
  socket.end(
    `HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n${extra}\r\n`,
  );
}

export async function startServer(
  cfg: Config,
  redis?: Redis,
  /** Called once when no socket has been open for cfg.idleStopMs (if set). */
  onIdle?: () => void,
): Promise<Server> {
  // Listen while Redis connects: a just-woken machine takes connections sooner, and they
  // wait for Redis (REDIS_WAIT_MS) instead of being refused by the proxy.
  const r = redis ?? createRedis(cfg.redisUrl);
  const instance = randomUUID();
  /** Matches the web app's /api/health `realtime.redis` when both use the same Redis and secret. */
  const fingerprint = redisFingerprint(cfg.ticketSecret, cfg.redisUrl, cfg.redisPrefix);
  /** This process on the room channels (the web app's instances have their own ids). */
  const source = `rt:${instance}`;
  const ownerKey = (room: string) => `${cfg.redisPrefix}room:${room}:owner`;
  const channel = (room: string) => `${cfg.redisPrefix}room:${room}:events`;
  /** The site's presence set (apps/web/lib/realtime/presence.ts): "<room>:<user>:<conn>" by expiry. */
  const presenceKey = (room: string) => `${cfg.redisPrefix}room:${room}:presence`;

  /**
   * Whether the slice must be published: someone other than `sender` has the room open (the
   * site's presence set) and wasn't reached on this machine (`reached`). Fails open: unknown,
   * unreadable or not fresh counts as yes. A room stream subscribes to the channel before it
   * joins the presence set, so anyone listed is already listening. Re-read in the background
   * (about once a second at most per room, while someone draws); the answer in hand is used
   * meanwhile. Only previews are at stake: finished strokes reach everyone through the site.
   */
  function needsPublish(roomId: string, room: Room, sender: string, reached: Set<string>) {
    const w = room.watchers;
    const age = Date.now() - w.at;
    const remote = w.users === null || [...w.users].some((u) => u !== sender && !reached.has(u));
    if (!w.checking && age >= (remote ? WATCHERS_OTHERS_MS : WATCHERS_REFRESH_MS)) {
      w.checking = true;
      r.cmd
        .sendCommand(["ZRANGEBYSCORE", presenceKey(roomId), String(Date.now()), "+inf"])
        .then((keys) => {
          const users = new Set<string>();
          for (const k of Array.isArray(keys) ? keys : []) {
            const u = String(k).split(":")[1];
            if (u) users.add(u);
          }
          w.users = users;
        })
        .catch(() => {
          w.users = null;
        })
        .finally(() => {
          w.at = Date.now();
          w.checking = false;
        });
    }
    // "Nobody needs it" is trusted only while fresh: an old answer (from before someone came
    // in, or before a quiet spell) must not swallow the first slices of the next stroke.
    return remote || age >= WATCHERS_TRUST_MS;
  }

  const rooms = new Map<string, Room>();
  const perUser = new Map<string, number>();
  const stats: Stats = {
    accepted: 0,
    refused: {},
    replayed: 0,
    relayed: 0,
    skipped: 0,
    local: 0,
    dropped: 0,
    rejected: {},
  };
  let draining = false;
  let seq = 0;
  let open = 0;
  /** Upgrades past the first checks, not yet a socket or refused (one may claim a room). */
  let pending = 0;
  let idled = false;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  const busy = () => open > 0 || pending > 0 || draining || idled;
  /** Nothing open or in flight: start the idle countdown; anything else: stop it. */
  const idleCheck = () => {
    if (!cfg.idleStopMs || !onIdle) return;
    if (busy()) {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = null;
      return;
    }
    if (idleTimer) return;
    idleTimer = setTimeout(() => {
      idleTimer = null;
      // Something started meanwhile: its end (close, refusal) starts a new countdown.
      if (busy()) return;
      idled = true; // once per process
      onIdle();
    }, cfg.idleStopMs);
  };

  const refused = (reason: string) => (stats.refused[reason] = (stats.refused[reason] ?? 0) + 1);
  const rejected = (reason: string) => (stats.rejected[reason] = (stats.rejected[reason] ?? 0) + 1);

  /** Owner check for a connection to `room`. Returns where it should go. */
  async function owner(room: string): Promise<"here" | { replay: string }> {
    const key = ownerKey(room);
    const claimed = await r.cmd.set(key, cfg.machineId, { NX: true, PX: OWNER_TTL_MS });
    if (claimed) return "here";
    const current = await r.cmd.get(key);
    if (!current || current === cfg.machineId) return "here";
    return cfg.onFly ? { replay: current } : "here";
  }

  async function join(roomId: string, c: Client) {
    let room = rooms.get(roomId);
    if (!room) {
      room = {
        clients: new Set(),
        owned: false,
        watchers: { users: null, at: 0, checking: false },
      };
      rooms.set(roomId, room);
    }
    room.clients.add(c);
    // Learn who else is there before the first stroke (in the background).
    needsPublish(roomId, room, c.ticket.user, new Set());
    // A Redis blip here must not reject: the socket is already in `rooms`, and the close
    // handler only leaves after this settles. The next renewal (OWNER_RENEW_MS) corrects
    // `owned` either way.
    try {
      room.owned = (await r.cmd.get(ownerKey(roomId))) === cfg.machineId;
    } catch (e) {
      log("warn", "owner check failed", errInfo(e));
    }
    return room;
  }

  async function leave(roomId: string, c: Client) {
    const room = rooms.get(roomId);
    if (!room) return;
    room.clients.delete(c);
    if (room.clients.size) return;
    rooms.delete(roomId);
    await r.cmd
      .eval(RELEASE, { keys: [ownerKey(roomId)], arguments: [cfg.machineId] })
      .catch(() => {});
  }

  const renew = setInterval(() => {
    for (const [id, room] of rooms) {
      r.cmd
        .eval(RENEW, { keys: [ownerKey(id)], arguments: [cfg.machineId, String(OWNER_TTL_MS)] })
        .then((ok) => {
          room.owned = ok === 1;
          // Nobody owns it (expired during an outage): claim it again.
          if (!ok) return r.cmd.set(ownerKey(id), cfg.machineId, { NX: true, PX: OWNER_TTL_MS });
        })
        .then((v) => {
          if (v === "OK") room.owned = true;
        })
        .catch(() => {});
    }
  }, OWNER_RENEW_MS);
  renew.unref();

  const heartbeat = setInterval(() => {
    for (const room of rooms.values())
      for (const c of room.clients) {
        if (!c.alive) {
          c.ws.terminate();
          continue;
        }
        c.alive = false;
        c.ws.ping();
      }
  }, HEARTBEAT_MS);
  heartbeat.unref();

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_PAYLOAD,
    perMessageDeflate: false,
    handleProtocols: (protocols) => (protocols.has(PROTOCOL) ? PROTOCOL : false),
  });

  const server = http.createServer((req, res) => {
    if (req.url === "/healthz") {
      const ok = r.healthy() && !draining;
      res.writeHead(ok ? 200 : 503, { "content-type": "application/json" });
      res.end(
        JSON.stringify({ ok, machine: cfg.machineId, rooms: rooms.size, redis: fingerprint }),
      );
      return;
    }
    res.writeHead(404).end();
  });

  server.on("upgrade", (req, socket, head) => {
    pending++;
    idleCheck();
    void (async () => {
      const path = (req.url ?? "").split("?")[0];
      const m = ROOM_PATH.exec(path);
      if (!m) return (refused("path"), refuse(socket, 404));
      if (draining) return (refused("draining"), refuse(socket, 503));
      const origin = req.headers.origin;
      if (!origin || !cfg.allowedOrigins.has(origin))
        return (refused("origin"), refuse(socket, 403));
      const roomId = m[1];
      const offered = String(req.headers["sec-websocket-protocol"] ?? "")
        .split(",")
        .map((s) => s.trim());
      if (!offered.includes(PROTOCOL)) return (refused("protocol"), refuse(socket, 400));
      const raw = offered.find((p) => p.startsWith("t."))?.slice(2) ?? "";
      const listens = offered.includes(RECEIVE_PROTOCOL);
      const check = verifyTicket(cfg.ticketSecret, raw);
      if (!check.ok) return (refused(`ticket:${check.reason}`), refuse(socket, 401));
      const ticket = check.ticket;
      if (ticket.room !== roomId) return (refused("ticket:room"), refuse(socket, 403));
      if (!r.healthy())
        await Promise.race([r.ready, new Promise((res) => setTimeout(res, REDIS_WAIT_MS))]).catch(
          () => {},
        );
      if (!r.healthy()) return (refused("redis"), refuse(socket, 503));

      // Routing first: a replayed request reaches the owner with the ticket unspent.
      let where: Awaited<ReturnType<typeof owner>>;
      try {
        where = await owner(roomId);
      } catch (e) {
        log("warn", "owner lookup failed", errInfo(e));
        return (refused("redis"), refuse(socket, 503));
      }
      if (where !== "here") {
        stats.replayed++;
        return refuse(socket, cfg.replayStatus, { "fly-replay": `instance=${where.replay}` });
      }
      // Spend the ticket once: a copied ticket can't open a second socket.
      try {
        const fresh = await r.cmd.set(`${cfg.redisPrefix}ticket:${ticket.jti}`, "1", {
          NX: true,
          PXAT: ticket.exp + 5_000,
        });
        if (!fresh) return (refused("ticket:replay"), refuse(socket, 401));
      } catch (e) {
        log("warn", "ticket spend failed", errInfo(e));
        return (refused("redis"), refuse(socket, 503));
      }
      if ((perUser.get(ticket.user) ?? 0) >= MAX_SOCKETS_PER_USER)
        return (refused("user-limit"), refuse(socket, 429));

      wss.handleUpgrade(req, socket, head, (ws) => {
        // Counted again now: upgrades of the same person that were in flight together all
        // passed the check above, and only one of them may take the last place.
        const mine = perUser.get(ticket.user) ?? 0;
        if (mine >= MAX_SOCKETS_PER_USER) {
          refused("user-limit");
          ws.close(1013, "Too many connections");
          return;
        }
        perUser.set(ticket.user, mine + 1);
        stats.accepted++;
        open++;
        idleCheck();
        const c: Client = {
          ws,
          alive: true,
          ticket,
          tokens: RATE_BURST,
          last: Date.now(),
          dropped: 0,
          grants: new Map(),
          listens,
          slowSince: 0,
        };
        let joined: Promise<unknown> | null = join(roomId, c).then(
          (room) =>
            send(ws, { t: "hello", machine: cfg.machineId, room: roomId, owner: room.owned }),
          (e) => {
            // Never an unhandled rejection (it would stop the whole process): close this one.
            log("error", "join failed", errInfo(e));
            ws.close(1011, "Try again");
          },
        );
        ws.on("message", (data: RawData, isBinary) => onMessage(c, roomId, data, isBinary));
        ws.on("close", () => {
          open--;
          idleCheck();
          perUser.set(ticket.user, (perUser.get(ticket.user) ?? 1) - 1);
          if (!perUser.get(ticket.user)) perUser.delete(ticket.user);
          // Always leave, even if joining failed, so the room and its owner key go.
          const settled = joined ?? Promise.resolve();
          joined = null;
          void settled
            .catch(() => {})
            .then(() => leave(roomId, c))
            .catch((e) => log("warn", "leave failed", errInfo(e)));
        });
        ws.on("pong", () => (c.alive = true));
        ws.on("error", () => {});
      });
    })()
      .catch((e) => {
        log("error", "upgrade failed", errInfo(e));
        refuse(socket, 500);
      })
      .finally(() => {
        // A socket that opened is counted in `open` by now (handleUpgrade calls back first).
        pending--;
        idleCheck();
      });
  });

  function onMessage(c: Client, roomId: string, data: RawData, isBinary: boolean) {
    const now = Date.now();
    c.tokens = Math.min(RATE_BURST, c.tokens + ((now - c.last) / 1000) * RATE_PER_S);
    c.last = now;
    if (c.tokens < 1) {
      stats.dropped++;
      if (++c.dropped > MAX_DROPPED) c.ws.close(1008, "Too many messages");
      return;
    }
    c.tokens--;
    if (isBinary) return void c.ws.close(1003, "Text only");
    let msg: { t?: unknown; d?: unknown; n?: unknown };
    try {
      msg = JSON.parse(data.toString());
    } catch {
      return void c.ws.close(1007, "Not JSON");
    }
    if (msg.t === "ping") return send(c.ws, { t: "pong", n: msg.n, machine: cfg.machineId });
    if (msg.t === "grant") return onGrant(c, roomId, (msg as { g?: unknown }).g, now);
    if (msg.t === "live") return onLive(c, roomId, msg.d, now);
    c.ws.close(1008, "Unknown message");
  }

  function onGrant(c: Client, roomId: string, raw: unknown, now: number) {
    const check = verifyGrant(cfg.ticketSecret, raw, now);
    const bad = !check.ok
      ? `grant:${check.reason}`
      : check.grant.room !== roomId || check.grant.user !== c.ticket.user
        ? "grant:other"
        : null;
    if (bad || !check.ok) {
      rejected(bad ?? "grant");
      return send(c.ws, { t: "refused", reason: "grant" });
    }
    const { canvas, exp, audience } = check.grant;
    c.grants.delete(canvas);
    while (c.grants.size >= MAX_GRANTS) c.grants.delete(c.grants.keys().next().value!);
    c.grants.set(canvas, { exp, audience });
    send(c.ws, { t: "granted", projectId: canvas, exp });
  }

  function onLive(c: Client, roomId: string, d: unknown, now: number) {
    const slice = parseSlice(d);
    if (!slice) {
      rejected("slice");
      return send(c.ws, { t: "refused", reason: "slice" });
    }
    const g = c.grants.get(slice.projectId);
    if (!g || g.exp <= now) {
      if (g) c.grants.delete(slice.projectId);
      rejected(g ? "grant:expired" : "grant:none");
      return send(c.ws, {
        t: "refused",
        reason: "grant",
        projectId: slice.projectId,
        seq: slice.seq,
      });
    }
    const out = { ...slice, userId: c.ticket.user };
    const room = rooms.get(roomId);
    // Straight to the others' sockets on this machine (every socket of a room is on its
    // owner), only to people the grant says may see this canvas, never back to the sender.
    const reached = new Set<string>();
    if (room && g.audience) {
      let frame: string | null = null;
      for (const o of room.clients) {
        const u = o.ticket.user;
        if (o === c || !o.listens || u === c.ticket.user || !g.audience.has(u)) continue;
        reached.add(u);
        if (o.ws.bufferedAmount > SLOW_BYTES) {
          o.slowSince ||= now;
          if (now - o.slowSince > SLOW_CLOSE_MS) o.ws.close(1013, "Too far behind");
          continue; // a preview it can do without
        }
        o.slowSince = 0;
        frame ??= JSON.stringify({ t: "live", d: out });
        o.ws.send(frame);
        stats.local++;
      }
    }
    // Everyone else who has the room open was reached here (or nobody else has): no Redis.
    if (room && !needsPublish(roomId, room, c.ticket.user, reached)) {
      stats.skipped++;
      return;
    }
    // The web app's bus format (apps/web/lib/realtime/bus.ts Wire): the room comes from the
    // channel, the sender from the ticket.
    const wire = { v: 1, src: source, n: ++seq, t: "live", d: out };
    stats.relayed++;
    r.cmd.publish(channel(roomId), JSON.stringify(wire)).catch(() => {
      rejected("publish");
      send(c.ws, {
        t: "refused",
        reason: "unavailable",
        projectId: slice.projectId,
        seq: slice.seq,
      });
    });
  }

  await new Promise<void>((resolve) => server.listen(cfg.port, resolve));
  const port = (server.address() as import("node:net").AddressInfo).port;
  log("info", "realtime listening", {
    port,
    machine: cfg.machineId,
    fly: cfg.onFly,
    bootMs: Math.round(performance.now()),
  });
  idleCheck();

  // Counts since the last line (sockets, slices published and skipped, refusals), to see
  // what the service costs: nothing when nothing happened.
  let last = { accepted: 0, relayed: 0, local: 0, skipped: 0, dropped: 0, rejected: 0, refused: 0 };
  const sum = (o: Record<string, number>) => Object.values(o).reduce((a, b) => a + b, 0);
  const logStats = (final = false) => {
    const now = {
      accepted: stats.accepted,
      relayed: stats.relayed,
      local: stats.local,
      skipped: stats.skipped,
      dropped: stats.dropped,
      rejected: sum(stats.rejected),
      refused: sum(stats.refused),
    };
    const delta = Object.fromEntries(
      Object.entries(now).map(([k, v]) => [k, v - last[k as keyof typeof last]]),
    );
    last = now;
    if (!final && open === 0 && Object.values(delta).every((v) => v === 0)) return;
    log("info", "stats", { ...delta, open, rooms: rooms.size, final });
  };
  const statsTimer = setInterval(() => logStats(), STATS_EVERY_MS);
  statsTimer.unref();

  return {
    port,
    get open() {
      return open;
    },
    machineId: cfg.machineId,
    stats,
    rooms,
    async shutdown() {
      if (draining) return;
      draining = true;
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = null;
      clearInterval(renew);
      clearInterval(heartbeat);
      clearInterval(statsTimer);
      logStats(true);
      server.close();
      // Spread reconnects so a deploy doesn't arrive at the new instances all at once.
      for (const room of rooms.values())
        for (const c of room.clients)
          send(c.ws, { t: "reconnect", inMs: Math.floor(Math.random() * 3000) });
      await Promise.allSettled(
        [...rooms.keys()].map((id) =>
          r.cmd.eval(RELEASE, { keys: [ownerKey(id)], arguments: [cfg.machineId] }),
        ),
      );
      const deadline = Date.now() + DRAIN_MS;
      while (wss.clients.size && Date.now() < deadline)
        await new Promise((res) => setTimeout(res, 100));
      for (const ws of wss.clients) ws.close(1012, "Restarting");
      if (!redis) await r.close();
    },
  };
}

if (import.meta.main) {
  let cfg: Config;
  try {
    cfg = loadConfig();
  } catch (e) {
    console.error((e as Error).message);
    process.exit(1);
  }
  const stop = (why: string) => {
    log("info", "draining", { why });
    void s.shutdown().then(() => process.exit(0));
  };
  // Idle: exit 0, so Fly stops the machine (and starts it again on the next connection).
  const s = await startServer(cfg, undefined, () => stop("idle"));
  process.on("SIGTERM", () => stop("SIGTERM"));
  process.on("SIGINT", () => stop("SIGINT"));
}
