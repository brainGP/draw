import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { randomBytes } from "node:crypto";
import WebSocket from "ws";
import { createClient } from "@redis/client";
import { startTestRedis, type TestRedis } from "../../web/test/helpers/redis.ts";
import { startServer, PROTOCOL, RECEIVE_PROTOCOL, type Server } from "../src/server.ts";
import { connectRedis } from "../src/redis.ts";
import { redisFingerprint, signGrant, signTicket } from "../src/ticket.ts";
import type { Config } from "../src/config.ts";

const SECRET = randomBytes(32).toString("hex");
const ORIGIN = "http://localhost:3000";
const hex = () => randomBytes(12).toString("hex");

let redis: TestRedis;
const prefix = `t${randomBytes(4).toString("hex")}:`;
const servers: Server[] = [];

function cfg(machineId: string, onFly = false): Config {
  return {
    port: 0,
    redisUrl: redis.url,
    redisPrefix: prefix,
    ticketSecret: SECRET,
    allowedOrigins: new Set([ORIGIN]),
    machineId,
    onFly,
    replayStatus: 307,
    idleStopMs: 0,
  };
}
async function server(machineId: string, onFly = false) {
  const s = await startServer(cfg(machineId, onFly));
  servers.push(s);
  return s;
}

type Opened = { ws: WebSocket; hello: { machine: string; owner: boolean }; inbox: unknown[] };

/** Opens a room socket, or resolves with the HTTP status (and headers) of a refusal. */
function open(
  s: Server,
  room: string,
  opts: {
    user?: string;
    ticket?: string;
    origin?: string;
    protocols?: string[];
    /** Offer RECEIVE_PROTOCOL: others' strokes in progress come over this socket. */
    listen?: boolean;
  } = {},
): Promise<Opened | { status: number; headers: http.IncomingHttpHeaders }> {
  const ticket = opts.ticket ?? signTicket(SECRET, room, opts.user ?? hex());
  const ws = new WebSocket(
    `ws://127.0.0.1:${s.port}/rooms/${room}`,
    opts.protocols ?? [PROTOCOL, `t.${ticket}`, ...(opts.listen ? [RECEIVE_PROTOCOL] : [])],
    {
      origin: opts.origin ?? ORIGIN,
    },
  );
  const inbox: unknown[] = [];
  return new Promise((resolve, reject) => {
    ws.on("unexpected-response", (_req, res) =>
      resolve({ status: res.statusCode!, headers: res.headers }),
    );
    ws.on("error", reject);
    // Accepted, then closed before hello (e.g. over the per-user limit): the close code.
    ws.on("close", (code) => resolve({ status: code, headers: {} }));
    ws.on("message", (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.t === "hello") resolve({ ws, hello: m, inbox });
      else inbox.push(m);
    });
  });
}
const opened = (x: Awaited<ReturnType<typeof open>>): Opened => {
  if (!("ws" in x)) throw new Error(`refused with ${x.status}`);
  return x;
};
/** The HTTP status of a refused connection (101 if it was accepted, then closed). */
const status = async (p: ReturnType<typeof open>) => {
  const r = await p;
  if ("ws" in r) {
    r.ws.close();
    return 101;
  }
  return r.status;
};
const until = async (fn: () => boolean, ms = 2000) => {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
};

before(async () => {
  redis = await startTestRedis();
});
after(async () => {
  for (const s of servers) await s.shutdown();
  await redis.dispose();
});

describe("who may connect", () => {
  it("refuses a missing, forged, expired, other-room or reused ticket, and a foreign origin", async () => {
    const s = await server("m-auth");
    const room = hex();
    assert.equal(await status(open(s, room, { protocols: [PROTOCOL] })), 401);
    assert.equal(
      await status(open(s, room, { ticket: signTicket("x".repeat(64), room, hex()) })),
      401,
    );
    assert.equal(
      await status(
        open(s, room, { ticket: signTicket(SECRET, room, hex(), Date.now() - 120_000) }),
      ),
      401,
    );
    assert.equal(await status(open(s, room, { ticket: signTicket(SECRET, hex(), hex()) })), 403);
    assert.equal(await status(open(s, room, { origin: "https://evil.example" })), 403);
    assert.equal(
      await status(open(s, room, { protocols: ["t." + signTicket(SECRET, room, hex())] })),
      400,
    );

    const ticket = signTicket(SECRET, room, hex());
    const first = opened(await open(s, room, { ticket }));
    assert.equal(await status(open(s, room, { ticket })), 401, "a ticket opens one socket only");
    first.ws.close();
    assert.equal(s.stats.refused["ticket:replay"], 1);
  });

  it("limits sockets per user", async () => {
    const s = await server("m-limit");
    const room = hex();
    const user = hex();
    const socks = [];
    for (let i = 0; i < 5; i++) socks.push(opened(await open(s, room, { user })));
    assert.equal(await status(open(s, room, { user })), 429);
    for (const o of socks) o.ws.close();
  });
});

/** A valid slice of a stroke in progress for `canvas`. */
const slice = (canvas: string, seq = 0, extra: Record<string, unknown> = {}) => ({
  projectId: canvas,
  strokeId: "s1",
  seq,
  pts: [10.04, 20, 1, 30, 40.06, 0.5],
  style: { color: 0x112233, size: 8, opacity: 1, erase: false },
  done: false,
  ...extra,
});

/** Messages published on a room's channel (what the web app's instances receive). */
/**
 * Someone with the room open, as the site's room stream does it: subscribed to the room
 * channel, then listed in the room's presence set (apps/web/lib/realtime/presence.ts).
 */
async function listen(room: string, viewer = hex()) {
  const sub = createClient({ url: redis.url });
  await sub.connect();
  const got: Record<string, unknown>[] = [];
  await sub.subscribe(`${prefix}room:${room}:events`, (m) => got.push(JSON.parse(m)));
  await present(room, viewer);
  return { got, close: () => sub.quit() };
}

/** Lists a connection in the room's presence set (expiring in `ms`; negative: expired). */
async function present(room: string, user: string, ms = 90_000) {
  const c = createClient({ url: redis.url });
  await c.connect();
  const key = `${room}:${user}:${hex()}`;
  await c.zAdd(`${prefix}room:${room}:presence`, { score: Date.now() + ms, value: key });
  await c.quit();
  return {
    leave: async () => {
      const d = createClient({ url: redis.url });
      await d.connect();
      await d.zRem(`${prefix}room:${room}:presence`, key);
      await d.quit();
    },
  };
}

/** Sends a grant and waits for the server's answer. */
async function grant(o: Opened, g: string) {
  const before = o.inbox.length;
  o.ws.send(JSON.stringify({ t: "grant", g }));
  await until(() => o.inbox.length > before);
  return o.inbox[o.inbox.length - 1] as { t: string; reason?: string };
}

describe("strokes in progress", () => {
  it("publishes a granted slice in the web app's bus format, from the ticket's user", async () => {
    const s = await server("m-pub");
    const [room, canvas, ada] = [hex(), hex(), hex()];
    const ch = await listen(room);
    const a = opened(await open(s, room, { user: ada }));
    assert.equal((await grant(a, signGrant(SECRET, room, ada, canvas, 20_000))).t, "granted");
    a.ws.send(JSON.stringify({ t: "live", d: slice(canvas, 0, { cancel: true, done: true }) }));
    await until(() => ch.got.length === 1);
    assert.deepEqual(ch.got[0], {
      v: 1,
      src: ch.got[0].src,
      n: 1,
      t: "live",
      d: {
        projectId: canvas,
        strokeId: "s1",
        seq: 0,
        pts: [10, 20, 1, 30, 40.1, 0.5],
        style: { color: 0x112233, size: 8, opacity: 1, erase: false },
        done: true,
        cancel: true,
        userId: ada,
      },
    });
    assert.match(String(ch.got[0].src), /^rt:/);
    assert.equal(a.inbox.filter((m) => (m as { t: string }).t === "live").length, 0);
    a.ws.close();
    await ch.close();
  });

  it("refuses slices without a valid grant for that canvas, room and person", async () => {
    const s = await server("m-grant");
    const [room, otherRoom, canvas, otherCanvas, ada, bo] = [
      hex(),
      hex(),
      hex(),
      hex(),
      hex(),
      hex(),
    ];
    const ch = await listen(room);
    const a = opened(await open(s, room, { user: ada }));
    const refusedLive = async (d: object) => {
      const before = a.inbox.length;
      a.ws.send(JSON.stringify({ t: "live", d }));
      await until(() => a.inbox.length > before);
      return a.inbox[a.inbox.length - 1] as { t: string; reason: string };
    };
    // No grant yet.
    assert.deepEqual(await refusedLive(slice(canvas)), {
      t: "refused",
      reason: "grant",
      projectId: canvas,
      seq: 0,
    });
    // Grants that aren't this socket's: another person's, another room's, forged, expired.
    for (const g of [
      signGrant(SECRET, room, bo, canvas, 20_000),
      signGrant(SECRET, otherRoom, ada, canvas, 20_000),
      signGrant("x".repeat(64), room, ada, canvas, 20_000),
      signGrant(SECRET, room, ada, canvas, -1),
      signGrant(SECRET, room, ada, canvas, 10 * 60_000),
      signTicket(SECRET, room, ada), // a ticket is not a grant
    ])
      assert.deepEqual(await grant(a, g), { t: "refused", reason: "grant" });
    assert.equal((await refusedLive(slice(canvas))).reason, "grant");
    // A grant for one canvas doesn't cover another.
    assert.equal((await grant(a, signGrant(SECRET, room, ada, canvas, 20_000))).t, "granted");
    assert.equal((await refusedLive(slice(otherCanvas))).reason, "grant");
    // Malformed slices, including one naming its own sender.
    for (const d of [
      slice(canvas, 0, { userId: bo }),
      slice(canvas, 0, { pts: [1, 2] }),
      slice(canvas, 0, { style: { color: 1, size: 8, opacity: 1, erase: false, x: 1 } }),
      slice(canvas, -1),
      slice(canvas, 0, { cancel: false }),
    ])
      assert.equal((await refusedLive(d)).reason, "slice");
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(ch.got.length, 0, "nothing refused was published");
    // A grant that runs out stops covering the canvas.
    assert.equal((await grant(a, signGrant(SECRET, room, ada, canvas, 150))).t, "granted");
    a.ws.send(JSON.stringify({ t: "live", d: slice(canvas, 1) }));
    await until(() => ch.got.length === 1);
    await new Promise((r) => setTimeout(r, 200));
    assert.equal((await refusedLive(slice(canvas, 2))).reason, "grant");
    assert.equal(ch.got.length, 1);
    a.ws.close();
    await ch.close();
  });

  it("closes sockets that send junk, binary, or too much", async () => {
    const s = await server("m-junk");
    const room = hex();
    const closeCode = (o: Opened) => new Promise<number>((r) => o.ws.on("close", (c) => r(c)));
    const a = opened(await open(s, room));
    a.ws.send("not json");
    assert.equal(await closeCode(a), 1007);
    const b = opened(await open(s, room));
    b.ws.send(JSON.stringify({ t: "admin", d: {} }));
    assert.equal(await closeCode(b), 1008);
    const c = opened(await open(s, room));
    c.ws.send(Buffer.from([1, 2, 3]));
    assert.equal(await closeCode(c), 1003);
    const d = opened(await open(s, room));
    d.ws.send(JSON.stringify({ t: "live", d: { pad: "x".repeat(20_000) } }));
    assert.equal(await closeCode(d), 1009);
  });

  it("drops a flood beyond the burst allowance, then closes it", async () => {
    const s = await server("m-flood");
    const [room, canvas, ada] = [hex(), hex(), hex()];
    const ch = await listen(room);
    const flood = opened(await open(s, room, { user: ada }));
    await grant(flood, signGrant(SECRET, room, ada, canvas, 20_000));
    const closed = new Promise<number>((r) => flood.ws.on("close", (c) => r(c)));
    for (let i = 0; i < 400; i++) flood.ws.send(JSON.stringify({ t: "live", d: slice(canvas, i) }));
    assert.equal(await closed, 1008);
    await until(() => ch.got.length >= 55);
    await new Promise((r) => setTimeout(r, 100));
    assert.ok(ch.got.length <= 70, `burst allowance only, got ${ch.got.length}`);
    await ch.close();
  });

  it("two instances in one room publish under their own ids (the web bus keeps both)", async () => {
    const [s1, s2] = [await server("m-x1"), await server("m-x2")];
    const [room, canvas, ada, bo] = [hex(), hex(), hex(), hex()];
    const ch = await listen(room);
    const a = opened(await open(s1, room, { user: ada }));
    const b = opened(await open(s2, room, { user: bo }));
    await grant(a, signGrant(SECRET, room, ada, canvas, 20_000));
    await grant(b, signGrant(SECRET, room, bo, canvas, 20_000));
    a.ws.send(JSON.stringify({ t: "live", d: slice(canvas, 0) }));
    b.ws.send(JSON.stringify({ t: "live", d: slice(canvas, 0) }));
    await until(() => ch.got.length === 2);
    assert.notEqual(ch.got[0].src, ch.got[1].src);
    assert.deepEqual(
      ch.got.map((m) => (m.d as { userId: string }).userId).sort(),
      [ada, bo].sort(),
    );
    a.ws.close();
    b.ws.close();
    await ch.close();
  });
});

describe("nobody else in the room", () => {
  /** Subscribed to the channel without being in the presence set: sees what is published. */
  async function tap(room: string) {
    const sub = createClient({ url: redis.url });
    await sub.connect();
    const got: Record<string, unknown>[] = [];
    await sub.subscribe(`${prefix}room:${room}:events`, (m) => got.push(JSON.parse(m)));
    return { got, close: () => sub.quit() };
  }
  const send = (o: Opened, canvas: string, seq: number) =>
    o.ws.send(JSON.stringify({ t: "live", d: slice(canvas, seq) }));
  /** The room's first look at who is there (started when the socket joins) is done. */
  const looked = (s: Server, room: string) =>
    until(() => (s.rooms.get(room)?.watchers.at ?? 0) > 0);

  it("accepts but doesn't publish while only the drawer (any of their tabs) or expired connections are there", async () => {
    const s = await server("m-alone");
    const [room, canvas, ada, bo] = [hex(), hex(), hex(), hex()];
    await present(room, ada); // the drawer's own room stream
    await present(room, ada); // and another tab of theirs
    await present(room, bo, -1_000); // someone whose connection expired
    const ch = await tap(room);
    const a = opened(await open(s, room, { user: ada }));
    assert.equal((await grant(a, signGrant(SECRET, room, ada, canvas, 20_000))).t, "granted");
    await looked(s, room);
    for (let i = 0; i < 5; i++) send(a, canvas, i);
    await until(() => s.stats.skipped === 5);
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(ch.got.length, 0, "no PUBLISH");
    assert.equal(a.inbox.filter((m) => (m as { t: string }).t === "refused").length, 0);
    a.ws.close();
    await ch.close();
  });

  it("publishes again within about a second of someone else opening the room", async () => {
    const s = await server("m-join");
    const [room, canvas, ada, bo] = [hex(), hex(), hex(), hex()];
    const ch = await tap(room);
    const a = opened(await open(s, room, { user: ada }));
    await grant(a, signGrant(SECRET, room, ada, canvas, 20_000));
    await looked(s, room);
    send(a, canvas, 0);
    await until(() => s.stats.skipped === 1);
    const bo1 = await present(room, bo); // Bo opens the room
    const joined = Date.now();
    let seq = 1;
    while (ch.got.length === 0) {
      assert.ok(Date.now() - joined < 2_500, "published again within the re-check time");
      send(a, canvas, seq++);
      await new Promise((r) => setTimeout(r, 90));
    }
    assert.equal((ch.got[0].d as { userId: string }).userId, ada);
    await bo1.leave();
    a.ws.close();
    await ch.close();
  });

  it("after a quiet spell, an old 'alone' doesn't swallow the first slice of the next stroke", async () => {
    const s = await server("m-stale");
    const [room, canvas, ada, bo] = [hex(), hex(), hex(), hex()];
    const ch = await tap(room);
    const a = opened(await open(s, room, { user: ada }));
    await grant(a, signGrant(SECRET, room, ada, canvas, 20_000));
    await looked(s, room); // alone when the socket joined
    const bo1 = await present(room, bo); // Bo comes in; nobody draws for a while
    await new Promise((r) => setTimeout(r, 1_600));
    send(a, canvas, 0); // a short stroke: one slice
    await until(() => ch.got.length === 1, 1_000);
    assert.equal(s.stats.skipped, 0);
    await bo1.leave();
    a.ws.close();
    await ch.close();
  });

  it("publishes when it can't read who is there (fails open)", async () => {
    const real = await connectRedis(redis.url);
    const cmd = new Proxy(real.cmd, {
      get(t, k) {
        const v = Reflect.get(t, k) as unknown;
        if (k === "sendCommand") return async () => Promise.reject(new Error("unreadable"));
        return typeof v === "function" ? (v as (...x: unknown[]) => unknown).bind(t) : v;
      },
    });
    const s = await startServer(cfg("m-open"), { ...real, cmd });
    const [room, canvas, ada] = [hex(), hex(), hex()];
    const ch = await tap(room);
    try {
      const a = opened(await open(s, room, { user: ada }));
      await grant(a, signGrant(SECRET, room, ada, canvas, 20_000));
      for (let i = 0; i < 3; i++) send(a, canvas, i);
      await until(() => ch.got.length === 3);
      assert.equal(s.stats.skipped, 0);
      a.ws.close();
    } finally {
      await ch.close();
      await s.shutdown();
      await real.close();
    }
  });
});

describe("receiving on the machine", () => {
  /** Subscribed to the channel without being in the presence set: sees what is published. */
  async function tap(room: string) {
    const sub = createClient({ url: redis.url });
    await sub.connect();
    const got: Record<string, unknown>[] = [];
    await sub.subscribe(`${prefix}room:${room}:events`, (m) => got.push(JSON.parse(m)));
    return { got, close: () => sub.quit() };
  }
  const lives = (o: Opened) =>
    o.inbox.filter((m) => (m as { t: string }).t === "live") as {
      d: { userId: string; seq: number };
    }[];
  const ready = (s: Server, room: string) => until(() => (s.rooms.get(room)?.watchers.at ?? 0) > 0);

  it("sends a slice straight to the others' sockets in the room, not back, and doesn't publish", async () => {
    const s = await server("m-fan");
    const [room, canvas, ada, bo] = [hex(), hex(), hex(), hex()];
    await present(room, ada);
    await present(room, bo); // Bo's room stream
    const ch = await tap(room);
    const a = opened(await open(s, room, { user: ada, listen: true }));
    const a2 = opened(await open(s, room, { user: ada, listen: true })); // Ada's other tab
    const b = opened(await open(s, room, { user: bo, listen: true }));
    const g = signGrant(SECRET, room, ada, canvas, 20_000, Date.now(), [ada, bo]);
    assert.equal((await grant(a, g)).t, "granted");
    await ready(s, room);
    for (let i = 0; i < 3; i++) a.ws.send(JSON.stringify({ t: "live", d: slice(canvas, i) }));
    await until(() => lives(b).length === 3);
    assert.deepEqual(
      lives(b).map((m) => [m.d.userId, m.d.seq]),
      [
        [ada, 0],
        [ada, 1],
        [ada, 2],
      ],
    );
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(lives(a).length + lives(a2).length, 0, "never back to the sender");
    assert.equal(ch.got.length, 0, "everyone was reached here: no PUBLISH");
    assert.equal(s.stats.local, 3);
    for (const o of [a, a2, b]) o.ws.close();
    await ch.close();
  });

  it("only to the grant's audience; anyone else in the room gets it through Redis", async () => {
    const s = await server("m-aud");
    const [room, canvas, ada, bo, cy] = [hex(), hex(), hex(), hex(), hex()];
    await present(room, bo);
    await present(room, cy);
    const ch = await tap(room);
    const a = opened(await open(s, room, { user: ada, listen: true }));
    const b = opened(await open(s, room, { user: bo, listen: true }));
    const c = opened(await open(s, room, { user: cy, listen: true })); // may not see this canvas
    await grant(a, signGrant(SECRET, room, ada, canvas, 20_000, Date.now(), [ada, bo]));
    await ready(s, room);
    a.ws.send(JSON.stringify({ t: "live", d: slice(canvas, 0) }));
    await until(() => lives(b).length === 1 && ch.got.length === 1);
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(lives(c).length, 0, "not in the audience: nothing on its socket");
    for (const o of [a, b, c]) o.ws.close();
    await ch.close();
  });

  it("an older grant (no audience) or an older browser (no rx.1): published, not sent here", async () => {
    const s = await server("m-old");
    const [room, canvas, canvas2, ada, bo] = [hex(), hex(), hex(), hex(), hex()];
    await present(room, bo);
    const ch = await tap(room);
    const a = opened(await open(s, room, { user: ada, listen: true }));
    const b = opened(await open(s, room, { user: bo, listen: true }));
    const oldB = opened(await open(s, room, { user: bo })); // a tab that doesn't take them
    await grant(a, signGrant(SECRET, room, ada, canvas, 20_000)); // no audience
    await ready(s, room);
    a.ws.send(JSON.stringify({ t: "live", d: slice(canvas, 0) }));
    await until(() => ch.got.length === 1);
    assert.equal(lives(b).length, 0);
    b.ws.close();
    await until(() => s.open === 2);
    // Bo has only the old tab now: reached nobody here, so Redis.
    await grant(a, signGrant(SECRET, room, ada, canvas2, 20_000, Date.now(), [ada, bo]));
    a.ws.send(JSON.stringify({ t: "live", d: slice(canvas2, 0) }));
    await until(() => ch.got.length === 2);
    assert.equal(lives(oldB).length, 0);
    a.ws.close();
    oldB.ws.close();
    await ch.close();
  });

  it("skips a socket far behind (previews), and closes it once it stays behind", async () => {
    const s = await server("m-slow");
    const [room, canvas, ada, bo] = [hex(), hex(), hex(), hex()];
    const a = opened(await open(s, room, { user: ada, listen: true }));
    const b = opened(await open(s, room, { user: bo, listen: true }));
    await grant(a, signGrant(SECRET, room, ada, canvas, 20_000, Date.now(), [ada, bo]));
    const slowOne = [...s.rooms.get(room)!.clients].find((x) => x.ticket.user === bo)!;
    Object.defineProperty(slowOne.ws, "bufferedAmount", { get: () => 2 << 20 });
    a.ws.send(JSON.stringify({ t: "live", d: slice(canvas, 0) }));
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(lives(b).length, 0, "skipped while far behind");
    const closed = new Promise<number>((r) => b.ws.on("close", (code) => r(code)));
    slowOne.slowSince = Date.now() - 11_000;
    a.ws.send(JSON.stringify({ t: "live", d: slice(canvas, 1) }));
    assert.equal(await closed, 1013);
    a.ws.close();
  });
});

describe("waking up", () => {
  it("listens before Redis is up: a connection that arrives meanwhile waits, then opens", async () => {
    const real = await connectRedis(redis.url);
    let up = false;
    let markUp!: () => void;
    const ready = new Promise<void>((r) => (markUp = r));
    const s = await startServer(cfg("m-wake"), {
      ...real,
      ready,
      healthy: () => up && real.healthy(),
    });
    try {
      const health = await fetch(`http://127.0.0.1:${s.port}/healthz`);
      assert.equal(health.status, 503, "listening, not ready");
      const opening = open(s, hex());
      let settled = false;
      void opening.then(() => (settled = true));
      await new Promise((r) => setTimeout(r, 300));
      assert.equal(settled, false, "waits for Redis instead of refusing");
      up = true;
      markUp();
      const a = opened(await opening);
      assert.equal(a.hello.machine, "m-wake");
      a.ws.close();
    } finally {
      await s.shutdown();
      await real.close();
    }
  });

  it("logs a line of counts when it stops (published, skipped), and no URL or secret", async () => {
    const lines: string[] = [];
    const orig = console.log;
    console.log = (...a: unknown[]) => void lines.push(a.map(String).join(" "));
    try {
      const s = await startServer(cfg("m-stats"));
      const [room, canvas, ada] = [hex(), hex(), hex()];
      const ch = await listen(room);
      const a = opened(await open(s, room, { user: ada }));
      await grant(a, signGrant(SECRET, room, ada, canvas, 20_000));
      for (let i = 0; i < 2; i++) a.ws.send(JSON.stringify({ t: "live", d: slice(canvas, i) }));
      await until(() => ch.got.length === 2);
      a.ws.close();
      await ch.close();
      await until(() => s.open === 0);
      await s.shutdown();
    } finally {
      console.log = orig;
    }
    const stats = lines.map((l) => JSON.parse(l)).find((l) => l.msg === "stats");
    assert.ok(stats, "a stats line");
    assert.equal(stats.final, true);
    assert.equal(stats.accepted, 1);
    assert.equal(stats.relayed, 2);
    assert.equal(stats.skipped, 0);
    const all = lines.join("\n");
    assert.ok(!all.includes(SECRET) && !all.includes(redis.url), "no secret or URL in the logs");
  });
});

describe("Redis blips", () => {
  it("a failed owner check while joining neither crashes nor leaves the room behind", async () => {
    const real = await connectRedis(redis.url);
    let failOwnerGet = true;
    const cmd = new Proxy(real.cmd, {
      get(target, prop, receiver) {
        if (prop === "get")
          return (key: string) => {
            if (failOwnerGet && key.endsWith(":owner")) {
              failOwnerGet = false;
              return Promise.reject(new Error("blip"));
            }
            return target.get(key);
          };
        const v = Reflect.get(target, prop, receiver);
        return typeof v === "function" ? v.bind(target) : v;
      },
    });
    const s = await startServer(cfg("m-blip"), { ...real, cmd });
    servers.push(s);
    const room = hex();
    const a = opened(await open(s, room));
    assert.equal(failOwnerGet, false, "the owner check failed once");
    assert.equal(s.rooms.has(room), true);
    a.ws.close();
    await until(() => !s.rooms.has(room));
    // A Redis it was given is the caller's to close.
    await s.shutdown();
    await real.close();
  });

  it("counts sockets per user again when several upgrades arrive together", async () => {
    const s = await server("m-burst");
    const room = hex();
    const user = hex();
    const results = await Promise.all(Array.from({ length: 8 }, () => open(s, room, { user })));
    const kept = results.filter((x): x is Opened => "ws" in x);
    assert.equal(kept.length, 5, "five open, the rest refused or closed");
    assert.equal(s.open, 5);
    for (const o of kept) o.ws.close();
    await until(() => s.open === 0);
  });
});

describe("health", () => {
  it("reports the Redis fingerprint (same Redis, prefix and secret as the site), nothing more", async () => {
    const s = await server("m-health");
    const h = (await fetch(`http://127.0.0.1:${s.port}/healthz`).then((r) => r.json())) as Record<
      string,
      unknown
    >;
    assert.equal(h.redis, redisFingerprint(SECRET, redis.url, prefix));
    assert.match(String(h.redis), /^[0-9a-f]{12}$/);
    assert.deepEqual(Object.keys(h).sort(), ["machine", "ok", "redis", "rooms"]);
    assert.ok(!JSON.stringify(h).includes(new URL(redis.url).hostname), "no host name");
  });
});

describe("routing (Fly)", () => {
  it("sends a connection to the room's owner with fly-replay, ticket unspent", async () => {
    const owner = await server("fly-owner", true);
    const other = await server("fly-other", true);
    const room = hex();
    const a = opened(await open(owner, room));
    assert.deepEqual(a.hello, { t: "hello", machine: "fly-owner", room, owner: true } as never);

    const ticket = signTicket(SECRET, room, hex());
    const r = await open(other, room, { ticket });
    assert.ok(!("ws" in r));
    assert.equal(r.status, 307);
    assert.equal(r.headers["fly-replay"], "instance=fly-owner");
    // Fly replays the same request to the owner: the ticket still works there.
    const b = opened(await open(owner, room, { ticket }));
    assert.equal(b.hello.machine, "fly-owner");
    assert.equal(other.stats.replayed, 1);
    a.ws.close();
    b.ws.close();
  });

  it("releases a room when its last socket leaves, and on shutdown tells clients to reconnect", async () => {
    const s = await server("fly-drain", true);
    const room = hex();
    const peek = createClient({ url: redis.url });
    await peek.connect();
    const key = `${prefix}room:${room}:owner`;
    const a = opened(await open(s, room));
    assert.equal(await peek.get(key), "fly-drain");
    a.ws.close();
    await until(() => !s.rooms.has(room));
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(await peek.get(key), null);

    const b = opened(await open(s, room));
    const closed = new Promise<number>((r) => b.ws.on("close", (c) => r(c)));
    b.ws.on("message", (raw) => {
      if (JSON.parse(raw.toString()).t === "reconnect") b.ws.close(1000);
    });
    await s.shutdown();
    assert.equal(await closed, 1000);
    assert.equal(await peek.get(key), null, "a drained instance owns nothing");
    const health = await fetch(`http://127.0.0.1:${s.port}/healthz`).catch(() => null);
    assert.equal(health, null, "no longer listening");
    await peek.close();
  });

  it("stops itself only after no socket has been open for the idle time", async () => {
    let idle = 0;
    const s = await startServer({ ...cfg("m-idle"), idleStopMs: 1000 }, undefined, () => idle++);
    servers.push(s);
    const room = hex();
    const a = opened(await open(s, room)); // before the countdown from start ends
    await new Promise((r) => setTimeout(r, 1200));
    assert.equal(idle, 0, "a socket is open: keep running");
    a.ws.close();
    await until(() => s.open === 0);
    const b = opened(await open(s, room)); // a new socket during the countdown cancels it
    await new Promise((r) => setTimeout(r, 700));
    assert.equal(idle, 0);
    b.ws.close();
    await until(() => idle === 1, 3000);
    await new Promise((r) => setTimeout(r, 1200));
    assert.equal(idle, 1, "called once");
    // Even if the process went on (here it does), it never asks twice.
    const c = opened(await open(s, room));
    c.ws.close();
    await until(() => s.open === 0);
    await new Promise((r) => setTimeout(r, 1300));
    assert.equal(idle, 1, "still once");
  });

  it("an upgrade still in flight (room claimed, no socket yet) keeps it running", async () => {
    const real = await connectRedis(redis.url);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    // The owner claim (SET NX) waits at the gate: the upgrade is in flight, no socket yet.
    const cmd = new Proxy(real.cmd, {
      get(t, k) {
        const v = Reflect.get(t, k) as unknown;
        if (k === "set")
          return async (...a: unknown[]) => {
            await gate;
            return (v as (...x: unknown[]) => unknown).apply(t, a);
          };
        return typeof v === "function" ? (v as (...x: unknown[]) => unknown).bind(t) : v;
      },
    });
    let idle = 0;
    const s = await startServer(
      { ...cfg("m-pending"), idleStopMs: 1000 },
      { ...real, cmd },
      () => idle++,
    );
    const room = hex();
    try {
      const opening = open(s, room);
      await new Promise((r) => setTimeout(r, 1500));
      assert.equal(idle, 0, "the in-flight upgrade counts as busy");
      assert.equal(s.open, 0, "and it isn't a socket yet");
      release();
      const a = opened(await opening);
      await new Promise((r) => setTimeout(r, 300));
      assert.equal(idle, 0);
      a.ws.close();
      await until(() => idle === 1, 3000);
    } finally {
      release();
      await s.shutdown();
      await real.close();
    }
  });

  it("never stops for idleness while draining", async () => {
    let idle = 0;
    const s = await startServer(
      { ...cfg("m-drain-idle"), idleStopMs: 300 },
      undefined,
      () => idle++,
    );
    await s.shutdown();
    await new Promise((r) => setTimeout(r, 700));
    assert.equal(idle, 0);
  });

  it("refuses new sockets while Redis is away, and takes them again after", async () => {
    const s = await server("m-outage");
    const room = hex();
    await redis.stop();
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(await status(open(s, room)), 503);
    await redis.start();
    const end = Date.now() + 15_000;
    let ok: Awaited<ReturnType<typeof open>> | null = null;
    while (Date.now() < end) {
      ok = await open(s, room);
      if ("ws" in ok) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    opened(ok!).ws.close();
  });
});
