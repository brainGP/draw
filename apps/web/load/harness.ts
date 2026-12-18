/**
 * Load-test harness: an isolated in-memory MongoDB replica set, the production build
 * (`next start`) on its own port, seeded users with sessions, bots that talk to the real API
 * (rooms, Server-Sent Events, live strokes, canvas updates), and a sampler for the server's
 * and the database's CPU and memory.
 *
 * Never reads .env files and never connects anywhere but localhost: it is safe to run on a
 * developer machine. Build first (`npm run build`).
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { startTestRedis, type TestRedis } from "../test/helpers/redis";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { mongo } from "mongoose";
import * as engine from "@drawtogether/engine";
import * as Y from "yjs";

const require = createRequire(import.meta.url);
const APP_DIR = path.join(__dirname, "..");
/** The server's event loop delay, one JSON line a second (see eventloop.cjs). */
export const ELD_FILE = path.join(
  process.env.LOAD_TMP ?? "/tmp",
  `drawtogether-load-eld-${process.pid}.jsonl`,
);

/** The server's event loop delay and heap between two moments. */
export function eventLoop(from: number, to: number) {
  let rows: { t: number; p50: number; p99: number; max: number; heapMb: number }[] = [];
  try {
    rows = readFileSync(ELD_FILE, "utf8")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l))
      .filter((r) => r.t >= from && r.t <= to);
  } catch {
    return null;
  }
  if (!rows.length) return null;
  const a = (k: "p50" | "p99" | "max" | "heapMb") => rows.map((r) => r[k]);
  const mean = (v: number[]) => Math.round((v.reduce((s, x) => s + x, 0) / v.length) * 10) / 10;
  return {
    delayP50Ms: mean(a("p50")),
    delayP99Ms: mean(a("p99")),
    delayMaxMs: Math.max(...a("max")),
    heapMaxMb: Math.max(...a("heapMb")),
  };
}

/* ------------------------------------------------------------------ server */

export type Env = {
  /** The first instance (setup calls go here). */
  base: string;
  /** Every server instance (INSTANCES, default 1); bots are spread over them. */
  bases: string[];
  db: mongo.Db;
  client: mongo.MongoClient;
  serverPid: number;
  serverPids: number[];
  mongoPid: number;
  /** The shared Redis: a throw-away local redis-server (the servers run in production mode, which refuses memory:). */
  redis: TestRedis;
  redisPid: number;
  stop: () => Promise<void>;
};

export async function startEnv(port = Number(process.env.LOAD_PORT ?? 3219)): Promise<Env> {
  if (!existsSync(path.join(APP_DIR, ".next", "BUILD_ID")))
    throw new Error("No production build found. Run `npm run build` first.");
  const instances = Math.max(1, Number(process.env.INSTANCES ?? 1));
  // Another server on a port would answer our health check and get our bots' requests.
  for (let i = 0; i < instances; i++) {
    const taken = await fetch(`http://localhost:${port + i}/`).then(
      () => true,
      () => false,
    );
    if (taken) throw new Error(`Port ${port + i} is in use: set LOAD_PORT to a free range`);
  }
  // A throw-away local Redis shared by the instances (never a real one).
  const redis = await startTestRedis();
  const rs = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: "wiredTiger" },
  });
  const uri = rs.getUri();
  const dbName = "drawtogether_load";
  const { INDEX_SPEC } = await import("../scripts/index-spec.mjs");
  const client = await mongo.MongoClient.connect(uri);
  const db = client.db(dbName);
  const spec = INDEX_SPEC as Record<
    string,
    { key: Record<string, 1 | -1>; options?: Record<string, unknown> }[]
  >;
  for (const coll of ["rooms", "canvasupdates", "canvasdocs", "roomlive", "roompresence"]) {
    await db.createCollection(coll);
    for (const ix of spec[coll]) await db.collection(coll).createIndex(ix.key, ix.options);
  }
  await db.collection("sessions").createIndex({ sessionToken: 1 }, { unique: true });
  await db.collection("users").createIndex({ email: 1 }, { unique: true });

  const spawnServer = async (p: number) => {
    const base = `http://localhost:${p}`;
    const server: ChildProcess = spawn(
      process.execPath,
      [require.resolve("next/dist/bin/next"), "start", "-p", String(p)],
      {
        cwd: APP_DIR,
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          NODE_ENV: "production",
          MONGODB_URI: uri,
          MONGODB_DB: dbName,
          REDIS_URL: redis.url,
          REDIS_PREFIX: "load:",
          // next start loads .env; this harness measures HTTP/SSE, never a deployed socket.
          REALTIME_URL: "",
          REALTIME_TICKET_SECRET: "",
          AUTH_SECRET: authSecret,
          AUTH_URL: base,
          AUTH_TRUST_HOST: "true",
          AUTH_GOOGLE_ID: "load-placeholder.apps.googleusercontent.com",
          AUTH_GOOGLE_SECRET: "load-placeholder",
          NEXT_TELEMETRY_DISABLED: "1",
          ...(process.env.POOL ? { MONGODB_MAX_POOL_SIZE: process.env.POOL } : {}),
          NODE_OPTIONS: [
            `--require ${path.join(__dirname, "eventloop.cjs")}`,
            process.env.LOAD_NODE_OPTIONS ?? "",
          ]
            .join(" ")
            .trim(),
          LOAD_ELD_FILE: p === port ? ELD_FILE : `${ELD_FILE}.${p}`,
          // Explicit isolated-only capacity/checkpoint experiments. Never read .env values.
          CANVAS_PRO_CAPACITY_ENABLED:
            process.env.F6_CAPACITY_CANDIDATE === "8mb" ? "true" : "false",
          CANVAS_CHECKPOINT_ENABLED: process.env.F6_CHECKPOINT_TEST === "true" ? "true" : "false",
        },
        stdio: ["ignore", "ignore", process.env.LOAD_SERVER_LOGS ? "inherit" : "ignore"],
      },
    );
    let up = false;
    for (let i = 0; i < 120 && !up; i++) {
      try {
        up = (await fetch(`${base}/api/health`)).ok;
      } catch {
        /* not up yet */
      }
      if (!up) await sleep(500);
    }
    if (!up) throw new Error(`The server on ${p} didn't start`);
    return { base, server };
  };
  const authSecret = randomBytes(32).toString("base64");
  const servers = await Promise.all(
    Array.from({ length: instances }, (_, i) => spawnServer(port + i)),
  );
  const base = servers[0].base;
  const mongoPid =
    (
      rs.servers[0] as unknown as {
        instanceInfo?: { instance?: { mongodProcess?: { pid?: number } } };
      }
    ).instanceInfo?.instance?.mongodProcess?.pid ?? 0;
  return {
    base,
    bases: servers.map((x) => x.base),
    db,
    client,
    serverPid: servers[0].server.pid!,
    serverPids: servers.map((x) => x.server.pid!),
    mongoPid,
    redis,
    redisPid: redis.pid,
    stop: async () => {
      for (const x of servers) x.server.kill("SIGTERM");
      await sleep(300);
      await client.close().catch(() => {});
      await rs.stop();
      await redis.dispose();
    },
  };
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/* ------------------------------------------------------------------ sampler */

type Sample = { t: number; cpu: number; rssMb: number };

/** CPU % (of one core) and memory of a process tree, once a second. */
export function sampler(pids: Record<string, number>) {
  const out: Record<string, Sample[]> = Object.fromEntries(Object.keys(pids).map((k) => [k, []]));
  const tick = () => {
    let table: string;
    try {
      table = execFileSync("ps", ["-A", "-o", "pid=,ppid=,%cpu=,rss="], { encoding: "utf8" });
    } catch {
      return;
    }
    const rows = table
      .trim()
      .split("\n")
      .map((l) => l.trim().split(/\s+/).map(Number));
    for (const [name, root] of Object.entries(pids)) {
      if (!root) continue;
      const tree = new Set([root]);
      let grew = true;
      while (grew) {
        grew = false;
        for (const [pid, ppid] of rows)
          if (tree.has(ppid) && !tree.has(pid)) {
            tree.add(pid);
            grew = true;
          }
      }
      let cpu = 0;
      let rss = 0;
      for (const [pid, , c, r] of rows)
        if (tree.has(pid)) {
          cpu += c;
          rss += r;
        }
      out[name].push({ t: Date.now(), cpu, rssMb: rss / 1024 });
    }
  };
  const timer = setInterval(tick, 1000);
  tick();
  return {
    stop() {
      clearInterval(timer);
      return Object.fromEntries(
        Object.entries(out).map(([k, v]) => {
          const cpu = v.map((s) => s.cpu);
          const rss = v.map((s) => s.rssMb);
          return [
            k,
            {
              cpuAvg: round(avg(cpu)),
              cpuMax: round(Math.max(0, ...cpu)),
              rssMaxMb: round(Math.max(0, ...rss)),
              rssEndMb: round(rss.at(-1) ?? 0),
            },
          ];
        }),
      );
    },
  };
}

/* ------------------------------------------------------------------ stats */

const avg = (a: number[]) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0);
export const round = (v: number, d = 1) => Math.round(v * 10 ** d) / 10 ** d;

export class Hist {
  private v: number[] = [];
  add(x: number) {
    this.v.push(x);
  }
  get count() {
    return this.v.length;
  }
  summary() {
    const s = [...this.v].sort((a, b) => a - b);
    const q = (p: number) => (s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : 0);
    return {
      n: s.length,
      p50: round(q(0.5)),
      p95: round(q(0.95)),
      p99: round(q(0.99)),
      max: round(s.at(-1) ?? 0),
    };
  }
}

export class Counter {
  readonly by = new Map<string, number>();
  add(k: string | number) {
    this.by.set(String(k), (this.by.get(String(k)) ?? 0) + 1);
  }
  toJSON() {
    return Object.fromEntries(this.by);
  }
}

/* ------------------------------------------------------------------ bots */

export type Bot = { id: string; name: string; cookie: string };

export async function makeBots(env: Env, n: number, prefix = "bot"): Promise<Bot[]> {
  const now = new Date();
  const users = Array.from({ length: n }, (_, i) => ({
    _id: new mongo.ObjectId(),
    name: `${prefix}${i}`,
    email: `${prefix}${i}.${randomBytes(4).toString("hex")}@example.com`,
    emailVerified: null,
    image: null,
    username: `${prefix}${i}_${randomBytes(2).toString("hex")}`,
    projectCount: 0,
    createdAt: now,
    updatedAt: now,
  }));
  await env.db.collection("users").insertMany(users);
  const sessions = users.map((u) => ({
    sessionToken: randomBytes(32).toString("hex"),
    userId: u._id,
    expires: new Date(Date.now() + 86400e3),
  }));
  await env.db.collection("sessions").insertMany(sessions);
  return users.map((u, i) => ({
    id: u._id.toHexString(),
    name: u.name,
    cookie: sessions[i].sessionToken,
  }));
}

export type CallResult = {
  status: number;
  ms: number;
  json?: unknown;
  bytes?: Uint8Array;
  /** Why the request failed without a response (status 0). */
  error?: string;
};

export async function call(
  env: Env,
  bot: Bot,
  pathname: string,
  init: { method?: string; json?: unknown; bytes?: Uint8Array; want?: "json" | "bytes" } = {},
): Promise<CallResult> {
  const headers: Record<string, string> = { cookie: `authjs.session-token=${bot.cookie}` };
  const method = init.method ?? (init.json !== undefined || init.bytes ? "POST" : "GET");
  if (method !== "GET") headers.origin = env.base;
  let body: BodyInit | undefined;
  if (init.json !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(init.json);
  } else if (init.bytes) {
    headers["content-type"] = "application/octet-stream";
    body = init.bytes as BodyInit;
  }
  const t0 = performance.now();
  try {
    const res = await fetch(env.base + pathname, { method, headers, body });
    let json: unknown;
    let bytes: Uint8Array | undefined;
    if (init.want === "bytes") bytes = new Uint8Array(await res.arrayBuffer());
    else {
      const text = await res.text();
      try {
        json = text ? JSON.parse(text) : undefined;
      } catch {
        json = text;
      }
    }
    return { status: res.status, ms: performance.now() - t0, json, bytes };
  } catch (err) {
    const cause = (err as { cause?: { code?: string } }).cause;
    return { status: 0, ms: performance.now() - t0, error: cause?.code ?? (err as Error).name };
  }
}

export type RoomJson = {
  id: string;
  code: string;
  status: string;
  mode: string;
  participants: { userId: string; canvasId: string | null }[];
  game: Record<string, unknown> | null;
};

/** Opens the room's event stream; `onEvent` gets each event. */
export function openStream(
  env: Env,
  bot: Bot,
  roomId: string,
  onEvent: (type: string, data: unknown) => void,
  /** Light: after hello, only count bytes (saves the load generator's CPU). */
  light = false,
) {
  const ac = new AbortController();
  const opened = performance.now();
  let helloMs = -1;
  const hello = (async () => {
    const res = await fetch(`${env.base}/api/rooms/${roomId}/stream`, {
      headers: { cookie: `authjs.session-token=${bot.cookie}`, accept: "text/event-stream" },
      signal: ac.signal,
    });
    if (!res.ok || !res.body) throw new Error(`stream ${res.status}`);
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    let resolveHello!: () => void;
    const gotHello = new Promise<void>((r) => (resolveHello = r));
    void (async () => {
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          if (light && helloMs >= 0) {
            onEvent("bytes", value.byteLength);
            continue;
          }
          buf += dec.decode(value, { stream: true });
          let i: number;
          while ((i = buf.indexOf("\n\n")) >= 0) {
            const chunk = buf.slice(0, i);
            buf = buf.slice(i + 2);
            let type = "message";
            let data = "";
            for (const line of chunk.split("\n")) {
              if (line.startsWith("event: ")) type = line.slice(7);
              else if (line.startsWith("data: ")) data += line.slice(6);
            }
            if (!data) continue;
            let parsed: unknown = data;
            try {
              parsed = JSON.parse(data);
            } catch {
              /* keep text */
            }
            if (type === "hello" && helloMs < 0) {
              helloMs = performance.now() - opened;
              resolveHello();
            }
            onEvent(type, parsed);
          }
        }
      } catch {
        /* aborted */
      }
    })();
    await gotHello;
    return helloMs;
  })();
  return { hello, close: () => ac.abort() };
}

/* ------------------------------------------------------------------ rooms */

export async function setupRoom(
  env: Env,
  people: Bot[],
  mode: string,
  extra: Record<string, unknown> = {},
  start = true,
): Promise<RoomJson> {
  const [host, ...rest] = people;
  const created = await call(env, host, "/api/rooms", { json: { mode, ...extra } });
  if (created.status !== 201)
    throw new Error(`create ${created.status} ${JSON.stringify(created.json)}`);
  const room = (created.json as { room: RoomJson }).room;
  for (const p of rest) {
    const j = await call(env, p, "/api/rooms/join", { json: { code: room.code } });
    if (j.status !== 200) throw new Error(`join ${j.status} ${JSON.stringify(j.json)}`);
  }
  if (!start)
    return ((await call(env, host, `/api/rooms/${room.id}`)).json as { room: RoomJson }).room;
  const s = await call(env, host, `/api/rooms/${room.id}`, {
    method: "PATCH",
    json: { action: "start" },
  });
  if (s.status !== 200) throw new Error(`start ${s.status} ${JSON.stringify(s.json)}`);
  return (s.json as { room: RoomJson }).room;
}

/* ------------------------------------------------------------------ strokes */

const BRUSH: engine.BrushParams = {
  v: 1,
  tip: { shape: "round", roundness: 1, angle: 0 },
  size: 12,
  minSize: 0.2,
  hardness: 0.8,
  opacity: 1,
  flow: 0.9,
  spacing: 0.1,
  accumulate: "over",
  dynamics: {
    pressure: { size: true, opacity: false, flow: false, curve: [0.25, 0.25, 0.75, 0.75] },
    tilt: { size: 0, angle: false },
    rotation: "fixed",
    jitter: { size: 0, angle: 0, scatter: 0, opacity: 0 },
  },
  smoothing: 0.3,
  stabilization: 0,
  stabilizerMode: "lazy",
  eraser: false,
};

/** A bot's copy of a canvas: loaded through /sync like the browser, then drawn on. */
export class BotCanvas {
  readonly store = engine.createDocStore();
  private brush!: Awaited<ReturnType<typeof engine.prepareBrush>>;
  private constructor(
    readonly projectId: string,
    readonly author: string,
  ) {}

  static async open(env: Env, bot: Bot, projectId: string) {
    const c = new BotCanvas(projectId, bot.id);
    c.brush = await engine.prepareBrush(BRUSH);
    const r = await call(env, bot, `/api/projects/${projectId}/sync`, {
      bytes: new Uint8Array(),
      want: "bytes",
    });
    if (r.status !== 200) throw new Error(`sync ${r.status}`);
    c.store.applyRemoteUpdate(r.bytes!);
    return c;
  }

  /** One finished stroke of `pts` (x, y, pressure triples), as the Yjs update the app sends. */
  stroke(pts: number[], color: number): Uint8Array {
    const samples: { x: number; y: number; pressure: number; t: number }[] = [];
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < pts.length; i += 3) {
      samples.push({ x: pts[i], y: pts[i + 1], pressure: pts[i + 2], t: (i / 3) * 11 });
      minX = Math.min(minX, pts[i]);
      minY = Math.min(minY, pts[i + 1]);
      maxX = Math.max(maxX, pts[i]);
      maxY = Math.max(maxY, pts[i + 1]);
    }
    const op = {
      v: 1,
      id: engine.newId(),
      k: "stroke",
      by: this.author,
      t: Date.now(),
      bbox: [
        Math.floor(minX - 12),
        Math.floor(minY - 12),
        Math.ceil(maxX + 12),
        Math.ceil(maxY + 12),
      ],
      brush: this.brush.hash,
      color,
      seed: Math.floor(Math.random() * 2 ** 31),
      samples: engine.encodeSamples(samples, { pressure: true, time: true }),
    } as never;
    const sent: Uint8Array[] = [];
    const off = this.store.onUpdate((u, remote) => {
      if (!remote) sent.push(u);
    });
    const layer = this.store.layers()[0].id;
    this.store.transact("local", (tx) => tx.addOp(layer, op, { brush: this.brush }));
    off();
    return sent.length === 1 ? sent[0] : Y.mergeUpdates(sent);
  }
}

/** A wandering pen path: `n` points (x, y, pressure) near (cx, cy). */
export function penPath(n: number, cx: number, cy: number, seed: number): number[] {
  let s = seed >>> 0 || 1;
  const rnd = () => (s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32;
  const out: number[] = [];
  let x = cx;
  let y = cy;
  let h = rnd() * Math.PI * 2;
  for (let i = 0; i < n; i++) {
    out.push(round(x), round(y), round(0.4 + 0.3 * Math.sin(i / 9), 2));
    h += (rnd() - 0.5) * 0.4;
    x += Math.cos(h) * 4;
    y += Math.sin(h) * 4;
  }
  return out;
}

/** The server's responsiveness: a health request every 250 ms (includes a DB ping). */
export function probe(env: Env) {
  const h = new Hist();
  let on = true;
  void (async () => {
    while (on) {
      const t0 = performance.now();
      try {
        await (await fetch(`${env.base}/api/health`)).text();
        h.add(performance.now() - t0);
      } catch {
        h.add(10_000);
      }
      await sleep(250);
    }
  })();
  return {
    stop() {
      on = false;
      return h.summary();
    },
  };
}

type ServerStatus = {
  opcounters: Record<string, number>;
  opLatencies: Record<string, { latency: number; ops: number }>;
  connections: { current: number };
};

/** MongoDB's own view: operations a second, average server-side latency, connections. */
export async function mongoStats(env: Env) {
  const read = async () =>
    (await env.client.db("admin").command({ serverStatus: 1 })) as unknown as ServerStatus;
  const a = await read();
  const t0 = Date.now();
  let peakConnections = a.connections.current;
  const timer = setInterval(async () => {
    try {
      peakConnections = Math.max(peakConnections, (await read()).connections.current);
    } catch {
      /* ignore */
    }
  }, 1000);
  return {
    async stop() {
      clearInterval(timer);
      const b = await read();
      const secs = (Date.now() - t0) / 1000;
      const ops = Object.fromEntries(
        Object.keys(b.opcounters).map((k) => [
          k,
          round((b.opcounters[k] - (a.opcounters[k] ?? 0)) / secs),
        ]),
      );
      const lat = Object.fromEntries(
        Object.keys(b.opLatencies).map((k) => {
          const dOps = b.opLatencies[k].ops - (a.opLatencies[k]?.ops ?? 0);
          const dLat = b.opLatencies[k].latency - (a.opLatencies[k]?.latency ?? 0);
          return [k, dOps ? round(dLat / dOps / 1000, 2) : 0];
        }),
      );
      return { opsPerSec: ops, avgServerLatencyMs: lat, peakConnections };
    },
  };
}

/** Redis over the run: commands/s, published messages/s, subscribed channels, memory. */
export async function redisStats(env: Env) {
  const { createClient } = await import("@redis/client");
  const c = createClient({ url: env.redis.url, socket: { reconnectStrategy: 100 } });
  c.on("error", () => {}); // an outage test stops Redis on purpose
  await c.connect();
  const info = async () => {
    const text = await c.info();
    const v: Record<string, number> = {};
    for (const line of text.split("\r\n")) {
      const [k, val] = line.split(":");
      if (val !== undefined && /^\d+(\.\d+)?$/.test(val)) v[k] = Number(val);
    }
    return v;
  };
  const a = await info();
  const t0 = Date.now();
  let peakChannels = 0;
  let peakClients = 0;
  const timer = setInterval(async () => {
    try {
      const ch = ((await c.sendCommand(["PUBSUB", "CHANNELS"])) as string[]).length;
      peakChannels = Math.max(peakChannels, ch);
      peakClients = Math.max(peakClients, (await info()).connected_clients ?? 0);
    } catch {
      /* ignore */
    }
  }, 1000);
  return {
    async stop() {
      clearInterval(timer);
      let b = a;
      for (let i = 0; i < 50; i++) {
        try {
          b = await info();
          break;
        } catch {
          await sleep(200);
        }
      }
      const secs = (Date.now() - t0) / 1000;
      await c.close().catch(() => {});
      return {
        // After an outage the counters restart from zero: the rates then cover the time since.
        commandsPerSec: round(
          Math.max(
            0,
            b.total_commands_processed -
              (b.uptime_in_seconds < secs ? 0 : a.total_commands_processed),
          ) / secs,
        ),
        netInputKBps: round((b.total_net_input_bytes - a.total_net_input_bytes) / 1024 / secs),
        netOutputKBps: round((b.total_net_output_bytes - a.total_net_output_bytes) / 1024 / secs),
        peakChannels,
        peakClients,
        usedMemoryMb: round((b.used_memory ?? 0) / 1048576),
      };
    },
  };
}
