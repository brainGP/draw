/**
 * Room load scenarios against the production build (see load/README.md):
 *
 *   draw   ROOMS rooms of PLAYERS people; DRAWERS of each room draw non-stop for DURATION s
 *          (live stroke slices every 90 ms, a canvas update per finished stroke), everyone
 *          listens. Measures request latency, live relay latency (sender → every listener),
 *          errors, and the server's and MongoDB's CPU and memory.
 *   idle   ROOMS rooms of PLAYERS people waiting in the lobby, all connected: hello time,
 *          memory per connection, a settings change reaching everyone, then every
 *          connection dropping and coming back at once (a deploy or a network blip).
 *   game   ROOMS 16-player games: everyone votes / submits at the same moment.
 *
 * Results go to LOAD_OUT (JSON) and the console.
 */
import { writeFileSync } from "node:fs";
import { Worker } from "node:worker_threads";
import { afterAll, beforeAll, expect, it } from "vitest";
import {
  BotCanvas,
  eventLoop,
  call,
  Counter,
  Hist,
  makeBots,
  mongoStats,
  redisStats,
  openStream,
  penPath,
  probe,
  round,
  sampler,
  setupRoom,
  sleep,
  startEnv,
  type Bot,
  type Env,
  type RoomJson,
} from "./harness";

const SCENARIO = process.env.LOAD_SCENARIO ?? "draw";
const ROOMS = Number(process.env.ROOMS ?? 1);
const PLAYERS = Number(process.env.PLAYERS ?? 16);
const DRAWERS = Number(process.env.DRAWERS ?? PLAYERS);
const DURATION = Number(process.env.DURATION ?? 20);
const MODE = process.env.ROOM_MODE ?? "shared";
const OUT = process.env.LOAD_OUT;
/** Only two listeners a room parse events (the rest just receive bytes). */
const LIGHT = process.env.LIGHT !== "0";
/** Load-generator threads for the draw scenario. */
const WORKERS = Number(process.env.WORKERS ?? 4);

let env: Env;
beforeAll(async () => {
  env = await startEnv();
});
afterAll(async () => {
  await env?.stop();
});

/** A short reason for a failed request (the network error code when there is one). */
const reason = (e: unknown) =>
  (e as { cause?: { code?: string } })?.cause?.code ?? String(e).slice(0, 40);

function report(name: string, data: Record<string, unknown>) {
  const out = { scenario: name, rooms: ROOMS, players: PLAYERS, mode: MODE, ...data };
  console.log(JSON.stringify(out, null, 2));
  if (OUT) writeFileSync(OUT, JSON.stringify(out, null, 2));
}

/** Processes to sample: each server instance, MongoDB, Redis, the load generator. */
function procs() {
  const p: Record<string, number> = { mongo: env.mongoPid, loadgen: process.pid };
  env.serverPids.forEach(
    (pid, i) => (p[env.serverPids.length > 1 ? `server${i}` : "server"] = pid),
  );
  if (env.redisPid) p.redis = env.redisPid;
  return p;
}

/** Rooms of bots, set up a few at a time (as people would trickle in). */
async function rooms(n: number, mode: string, start: boolean, extra = {}) {
  const out: { room: RoomJson; people: Bot[] }[] = [];
  const all = await makeBots(env, n * PLAYERS);
  for (let r = 0; r < n; r += 8) {
    const batch = await Promise.all(
      Array.from({ length: Math.min(8, n - r) }, async (_, k) => {
        const people = all.slice((r + k) * PLAYERS, (r + k + 1) * PLAYERS);
        return { room: await setupRoom(env, people, mode, extra, start), people };
      }),
    );
    out.push(...batch);
  }
  return out;
}

it.runIf(SCENARIO === "draw")("draw", async () => {
  const set = await rooms(ROOMS, MODE, true);
  // Each drawer's strokes, prepared up front (the canvas updates build on each other).
  const perDrawer = Math.ceil(DURATION / 2) + 2;
  const drawers = await Promise.all(
    set.flatMap(({ room, people }) =>
      people.slice(0, DRAWERS).map(async (p, i) => {
        const canvasId =
          MODE === "shared"
            ? room.participants[0].canvasId!
            : room.participants.find((x) => x.userId === p.id)!.canvasId!;
        const canvas = await BotCanvas.open(env, p, canvasId);
        const k = set.findIndex((x) => x.room.id === room.id) * PLAYERS + i;
        const strokes = Array.from({ length: perDrawer }, (_, n) => {
          const path = penPath(
            17 * 8,
            200 + (i % 8) * 180,
            200 + Math.floor(i / 8) * 180,
            k * 977 + n,
          );
          return {
            strokeId: `b${k}s${n}`,
            slices: Array.from({ length: 17 }, (_, q) => path.slice(q * 24, q * 24 + 24)),
            update: Buffer.from(canvas.stroke(path, 0x2f6bff)).toString("base64"),
          };
        });
        // People in one room are spread over the instances: their strokes must cross.
        return {
          roomId: room.id,
          userId: p.id,
          cookie: p.cookie,
          canvasId,
          strokes,
          base: env.bases[k % env.bases.length],
        };
      }),
    ),
  );
  const listeners = set.flatMap(({ room, people }, r) =>
    people.map((p, i) => ({
      roomId: room.id,
      userId: p.id,
      cookie: p.cookie,
      measured: !LIGHT || i >= PLAYERS - 2,
      base: env.bases[(r * PLAYERS + i + 1) % env.bases.length],
    })),
  );
  const strokeRoom = new Map<string, string>();
  for (const d of drawers) for (const s of d.strokes) strokeRoom.set(s.strokeId, d.roomId);
  const abs = () => performance.timeOrigin + performance.now();
  const startAt = abs() + 7000; // everyone connected first
  const endAt = startAt + DURATION * 1000;
  const W = Math.max(1, WORKERS);
  const part = <T>(a: T[], w: number) => a.filter((_, i) => i % W === w);
  let res: Record<string, unknown> = {};
  let pr: ReturnType<typeof probe> | null = null;
  let ms0: Awaited<ReturnType<typeof mongoStats>> | null = null;
  let smp: ReturnType<typeof sampler> | null = null;
  let rs0: Awaited<ReturnType<typeof redisStats>> | null = null;
  const t0wall = Date.now() + 7000;
  // REDIS_OUTAGE=seconds: Redis goes away that far into the drawing, for REDIS_OUTAGE_MS.
  const outage: { at: number; back: number | null; refusedAfterBackMs: number | null } | null =
    process.env.REDIS_OUTAGE && env.redis
      ? { at: Number(process.env.REDIS_OUTAGE), back: null, refusedAfterBackMs: null }
      : null;
  if (outage) {
    setTimeout(
      async () => {
        await env.redis!.stop();
        await sleep(Number(process.env.REDIS_OUTAGE_MS ?? 3000));
        await env.redis!.start();
        outage.back = performance.timeOrigin + performance.now();
      },
      7000 + outage.at * 1000,
    );
  }
  const startTimer = setTimeout(async () => {
    smp = sampler(procs());
    pr = probe(env);
    ms0 = await mongoStats(env);
    rs0 = await redisStats(env);
  }, 7000);
  const results = await Promise.all(
    Array.from(
      { length: W },
      (_, w) =>
        new Promise<WorkerOut>((resolve, reject) => {
          const worker = new Worker(new URL("./worker.mjs", import.meta.url), {
            workerData: {
              base: env.base,
              drawers: part(drawers, w),
              listeners: part(listeners, w),
              startAt,
              endAt,
            },
          });
          worker.once("message", resolve);
          worker.once("error", reject);
        }),
    ),
  );
  clearTimeout(startTimer);
  res = (smp as ReturnType<typeof sampler> | null)?.stop() ?? {};
  const healthMs = (pr as ReturnType<typeof probe> | null)?.stop() ?? null;
  const mongoServer =
    (await (ms0 as Awaited<ReturnType<typeof mongoStats>> | null)?.stop()) ?? null;
  const redisServer =
    (await (rs0 as Awaited<ReturnType<typeof redisStats>> | null)?.stop()) ?? null;
  const loop = eventLoop(t0wall, Date.now());

  // Match sends and receipts across threads.
  const sentAt = new Map<string, number>();
  const updAt = new Map<string, number[]>();
  const relay = new Hist();
  const updRelay = new Hist();
  const livePost = new Hist();
  const updPost = new Hist();
  const hello = new Hist();
  const status = new Counter();
  let sseBytes = 0;
  let streamErrors = 0;
  for (const r of results) {
    for (const [k, t] of r.liveSent) sentAt.set(k, t);
    for (const [by, t] of r.updSent) updAt.set(by, [...(updAt.get(by) ?? []), t]);
  }
  let liveRecv = 0;
  let leaked = 0;
  let duplicated = 0;
  const failed = new Set(results.flatMap((r) => r.liveFailed));
  const got = new Set<string>();
  for (const r of results) {
    for (const [room, key, t, who] of r.liveRecv) {
      liveRecv++;
      // A stroke from another room reaching this listener: a leak between rooms.
      if (strokeRoom.get(key.split("|")[0]) !== room) leaked++;
      const once = `${who}|${key}`;
      if (got.has(once)) duplicated++;
      got.add(once);
      const s0 = sentAt.get(`${room}|${key}`);
      if (s0 !== undefined) relay.add(t - s0);
    }
    for (const [, by, n, t] of r.updRecv) {
      const s0 = updAt.get(by)?.[n];
      if (s0 !== undefined) updRelay.add(t - s0);
    }
    r.livePostMs.forEach((v) => livePost.add(v));
    r.updatePostMs.forEach((v) => updPost.add(v));
    r.helloMs.forEach((v) => hello.add(v));
    for (const [k, v] of Object.entries(r.status)) for (let i = 0; i < v; i++) status.add(k);
    sseBytes += r.sseBytes;
    streamErrors += r.streamErrors;
  }
  const measuredPerRoom = LIGHT ? 2 : PLAYERS;
  if (outage?.back) {
    // How long after Redis was back slices were still refused (reconnect time).
    let last = 0;
    for (const k of failed) last = Math.max(last, sentAt.get(k) ?? 0);
    outage.refusedAfterBackMs = last ? round(Math.max(0, last - outage.back)) : 0;
  }
  // Each accepted slice should reach every measured listener in its room but the sender.
  const measured = listeners.filter((l) => l.measured);
  const measuredIn = new Map<string, Set<string>>();
  for (const l of measured)
    measuredIn.set(l.roomId, (measuredIn.get(l.roomId) ?? new Set()).add(l.userId));
  let expected = 0;
  const drawerOfStroke = new Map<string, string>();
  for (const d of drawers) for (const s of d.strokes) drawerOfStroke.set(s.strokeId, d.userId);
  for (const k of sentAt.keys()) {
    if (failed.has(k)) continue;
    const [room, strokeId] = k.split("|");
    const who = drawerOfStroke.get(strokeId);
    const set = measuredIn.get(room);
    if (set) expected += set.size - (who && set.has(who) ? 1 : 0);
  }
  report("draw", {
    drawersPerRoom: DRAWERS,
    workers: W,
    seconds: DURATION,
    requestsPerSec: round((livePost.count + updPost.count) / DURATION),
    livePerSec: round(livePost.count / DURATION),
    sseEventsPerSecServerSent: round(
      (livePost.count * (PLAYERS - 1) + updPost.count * PLAYERS) / DURATION,
    ),
    instances: env.bases.length,
    liveReceivedByMeasured: liveRecv,
    liveExpectedByMeasured: expected,
    liveRefused: failed.size,
    liveLost: Math.max(0, expected - (liveRecv - duplicated - leaked)),
    liveDuplicated: duplicated,
    liveLeakedAcrossRooms: leaked,
    measuredPerRoom,
    sseMbPerSec: round(sseBytes / 1e6 / DURATION, 2),
    helloMs: hello.summary(),
    livePostMs: livePost.summary(),
    updatePostMs: updPost.summary(),
    liveRelayMs: relay.summary(),
    updateRelayMs: updRelay.summary(),
    status: status.toJSON(),
    streamErrors,
    healthMs,
    serverEventLoop: loop,
    mongoServer,
    redisServer,
    redisOutage: outage,
    resources: res,
  });
  expect(livePost.count).toBeGreaterThan(0);
});

type WorkerOut = {
  livePostMs: number[];
  updatePostMs: number[];
  status: Record<string, number>;
  liveSent: [string, number][];
  updSent: [string, number][];
  updRecv: [string, string, number, number][];
  liveRecv: [string, string, number, string][];
  liveFailed: string[];
  sseBytes: number;
  helloMs: number[];
  streamErrors: number;
};

it.runIf(SCENARIO === "idle")("idle", async () => {
  const s = sampler(procs());
  const set = await rooms(ROOMS, MODE, false);
  const before = s.stop().server;
  const s2 = sampler(procs());
  const helloMs = new Hist();
  const errors = new Counter();
  const lastRoom = new Map<string, number>(); // bot → when the latest room event came
  const open = (room: RoomJson, p: Bot) => {
    const st = openStream(env, p, room.id, (type) => {
      if (type === "room") lastRoom.set(p.id, performance.now());
    });
    return st;
  };
  // A few at a time (see worker.mjs): the OS accept queue of a laptop is small.
  const ramp = async () => {
    const out: ReturnType<typeof open>[] = [];
    for (const { room, people } of set) {
      for (const p of people) out.push(open(room, p));
      await sleep(80);
    }
    return out;
  };
  const t0 = performance.now();
  let streams = await ramp();
  const hellos = await Promise.allSettled(streams.map((st) => st.hello));
  const firstWave = performance.now() - t0;
  for (const h of hellos)
    if (h.status === "fulfilled") helloMs.add(h.value);
    else errors.add(reason(h.reason));
  await sleep(3000);
  const connected = s2.stop().server;

  // The hosts change a setting: how long until everyone in each room sees it?
  const fan = new Hist();
  const tChange = performance.now();
  await Promise.all(
    set.map(({ room, people }) =>
      call(env, people[0], `/api/rooms/${room.id}`, {
        method: "PATCH",
        json: { action: "settings", rounds: 2 },
      }),
    ),
  );
  await sleep(4000);
  let missed = 0;
  for (const { people } of set)
    for (const p of people) {
      const t = lastRoom.get(p.id);
      if (t === undefined || t < tChange) missed++;
      else fan.add(t - tChange);
    }

  // Everyone drops and comes back at once.
  for (const st of streams) st.close();
  await sleep(1500);
  const storm = new Hist();
  const stormErr = new Counter();
  const s3 = sampler(procs());
  const t1 = performance.now();
  // All at once on purpose (kept-alive sockets are reused): a deploy or a network blip.
  streams = set.flatMap(({ room, people }) => people.map((p) => open(room, p)));
  const again = await Promise.allSettled(streams.map((st) => st.hello));
  const stormAll = performance.now() - t1;
  for (const h of again)
    if (h.status === "fulfilled") storm.add(h.value);
    else stormErr.add(reason(h.reason));
  const stormRes = s3.stop();
  for (const st of streams) st.close();

  const n = ROOMS * PLAYERS;
  report("idle", {
    connections: n,
    firstWaveMs: round(firstWave),
    helloMs: helloMs.summary(),
    errors: errors.toJSON(),
    serverRssBeforeMb: before.rssEndMb,
    serverRssConnectedMb: connected.rssEndMb,
    kbPerConnection: round(((connected.rssEndMb - before.rssEndMb) * 1024) / n),
    settingsFanoutMs: fan.summary(),
    settingsMissed: missed,
    reconnectStorm: {
      allBackMs: round(stormAll),
      helloMs: storm.summary(),
      errors: stormErr.toJSON(),
      resources: stormRes,
    },
  });
});

it.runIf(SCENARIO === "game")("game", async () => {
  const out: Record<string, unknown> = {};
  const human = <T>(v: T) => v;

  // Impostor: 16 accuse at the same instant.
  {
    const set = await rooms(ROOMS, "impostor", true);
    const status = new Counter();
    const ms = new Hist();
    for (const { room, people } of set) {
      let r = room;
      for (let i = 0; i < 80 && r.game && r.game.phase !== "vote"; i++) {
        const res = await call(env, people[0], `/api/rooms/${room.id}`, {
          method: "PATCH",
          json: { action: "next" },
        });
        r = (res.json as { room: RoomJson }).room ?? r;
      }
      expect(r.game?.phase).toBe("vote");
    }
    await Promise.all(
      set.flatMap(({ room, people }) =>
        people.map(async (p, i) => {
          const target = people[(i + 1) % people.length];
          const res = await call(env, p, `/api/rooms/${room.id}`, {
            method: "PATCH",
            json: { action: "vote", target: target.id },
          });
          status.add(res.status);
          ms.add(res.ms);
        }),
      ),
    );
    out.impostorVote = { status: status.toJSON(), ms: ms.summary() };
  }

  // Draw Battle: 15 rate the same drawing at the same instant.
  {
    const set = await rooms(ROOMS, "battle", true);
    const status = new Counter();
    const ms = new Hist();
    for (const { room, people } of set) {
      let r = room;
      for (let i = 0; i < 10 && r.game && r.game.phase !== "vote"; i++) {
        const res = await call(env, people[0], `/api/rooms/${room.id}`, {
          method: "PATCH",
          json: { action: "next" },
        });
        r = (res.json as { room: RoomJson }).room ?? r;
      }
      expect(r.game?.phase).toBe("vote");
    }
    await Promise.all(
      set.flatMap(({ room, people }) => {
        const up = room.participants[0];
        return people.slice(1).map(async (p) => {
          const res = await call(env, p, `/api/rooms/${room.id}`, {
            method: "PATCH",
            json: { action: "vote", target: up.canvasId, stars: 4 },
          });
          status.add(res.status);
          ms.add(res.ms);
        });
      }),
    );
    out.battleRate = { status: status.toJSON(), ms: ms.summary() };
  }

  // Telephone: 16 send their first sentence at the same instant.
  {
    const set = await rooms(ROOMS, "telephone", true);
    const status = new Counter();
    const ms = new Hist();
    await Promise.all(
      set.flatMap(({ room, people }) =>
        people.map(async (p) => {
          const res = await call(env, p, `/api/rooms/${room.id}`, {
            method: "PATCH",
            json: { action: "submit", text: `${p.name} rides a bike` },
          });
          status.add(res.status);
          ms.add(res.ms);
        }),
      ),
    );
    out.telephoneSubmit = { status: status.toJSON(), ms: ms.summary() };
  }
  report("game", human(out));
});
