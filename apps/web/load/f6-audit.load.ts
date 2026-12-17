/** Reproducible synthetic F6 profiling, never production. See docs/perf/F6_AUDIT.md. */
import { writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import mongoose, { Types } from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { expect, it, vi } from "vitest";
import * as Y from "yjs";
import {
  createDocStore,
  createInspectionDoc,
  inspectDocumentState,
  UNDO_DEPTH,
} from "@drawtogether/engine";
import { brushP, newStore, strokeOp, USER } from "../../../packages/engine/test/fixtures/doc";
import { packState, unpackState } from "@/lib/sync/codec";
import { connectDB } from "@/lib/db/connect";
import {
  appendRoomUpdate,
  canvasState,
  COMPACT_AT,
  ROOM_HISTORY_BUDGET,
} from "@/lib/sync/canvas-store";
import { ApiError } from "@/lib/api/errors";
// eslint-disable-next-line no-restricted-imports -- Isolated Vitest fixtures only.
import { runCanvasWrite } from "@/lib/sync/canvas-write-guard";
// eslint-disable-next-line no-restricted-imports -- Isolated fixture and explain only.
import { CanvasUpdate } from "@/models/CanvasUpdate";
import { Project } from "@/models/Project";
import { User } from "@/models/User";
import { CanvasSync } from "@/lib/drawing/canvas-sync";

vi.mock("server-only", () => ({}));
const scenario = process.env.F6_SCENARIO ?? "codec";
const count = Number(process.env.F6_ROWS ?? 5000);
const width = Number(process.env.F6_WIDTH ?? count + 1);
if (!["codec", "lifecycle", "database", "queue", "document", "hostroom"].includes(scenario))
  throw new Error("Unknown F6_SCENARIO");
for (const [name, value, minimum] of [
  ["F6_ROWS", count, 0],
  ["F6_WIDTH", width, 1],
  ["F6_CLIENTS", Number(process.env.F6_CLIENTS ?? 4), 1],
  ["F6_GROUP", Number(process.env.F6_GROUP ?? 64), 2],
  ["F6_PLAYERS", Number(process.env.F6_PLAYERS ?? 8), 1],
  ["F6_STROKES", Number(process.env.F6_STROKES ?? 30), 1],
  ["F6_PACE_MS", Number(process.env.F6_PACE_MS ?? 2000), 0],
  ["F6_EDGE_MARGIN", Number(process.env.F6_EDGE_MARGIN ?? 0), 0],
] as const)
  if (!Number.isSafeInteger(value) || value < minimum)
    throw new Error(`${name} must be an integer >= ${minimum}`);
const out: Record<string, unknown> = {
  scenario,
  count,
  width,
  pid: process.pid,
  versions: process.versions,
  reference: process.env.F6_REFERENCE ?? "working-tree",
  forcedGcAvailable: typeof (globalThis as { gc?: unknown }).gc === "function",
};
const memories: unknown[] = [];
out.memory = memories;
const snap = (stage: string) => {
  const memory = process.memoryUsage();
  memories.push({ stage, ...memory, maxRssKiB: process.resourceUsage().maxRSS });
};
const gc = async () => {
  await new Promise<void>((r) => setImmediate(r));
  (globalThis as { gc?: () => void }).gc?.();
  await new Promise<void>((r) => setImmediate(r));
};
const report = () => {
  if (process.env.LOAD_OUT) writeFileSync(process.env.LOAD_OUT, JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, null, 2));
};
async function map<T, R>(items: T[], fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(width, items.length) }, async () => {
      while (cursor < items.length) {
        const i = cursor++;
        results[i] = await fn(items[i]);
      }
    }),
  );
  return results;
}
function grouped(updates: Uint8Array[], group: number): Uint8Array {
  let level = updates;
  while (level.length > group) {
    const next: Uint8Array[] = [];
    for (let i = 0; i < level.length; i += group)
      next.push(Y.mergeUpdates(level.slice(i, i + group)));
    level = next;
  }
  return Y.mergeUpdates(level);
}

it.runIf(scenario === "document")(
  "samples document CPU and retained history at several sizes",
  async () => {
    const brush = await brushP();
    const results = [];
    const timed = (fn: () => unknown) => {
      const t = performance.now();
      fn();
      return performance.now() - t;
    };
    const distribution = (values: number[]) => {
      values.sort((a, b) => a - b);
      return {
        samples: values.length,
        p50: values[Math.floor(values.length * 0.5)],
        p95: values[Math.floor(values.length * 0.95)],
        max: values.at(-1),
      };
    };
    for (const size of [100, 1000, 5000]) {
      const store = newStore();
      const edits = [];
      for (let i = 0; i < size; i++)
        edits.push(
          timed(() =>
            store.transact("local", (tx) =>
              tx.addOp(store.layerIds()[0], strokeOp(brush, {}, i), { brush }),
            ),
          ),
        );
      const undos = [],
        redos = [];
      while (store.canUndo()) undos.push(timed(() => expect(store.undo()).toBe(true)));
      while (store.canRedo()) redos.push(timed(() => expect(store.redo()).toBe(true)));
      expect(store.ops(store.layerIds()[0])).toHaveLength(size);
      let encoded!: Uint8Array;
      const encodeMs = timed(() => {
        encoded = store.encodeDiff();
      });
      const replica = createDocStore();
      const integrateMs = timed(() => replica.applyRemoteUpdate(encoded));
      expect(replica.ops(replica.layerIds()[0])).toHaveLength(size);
      expect(inspectDocumentState(encoded).status).toBe("valid");
      results.push({
        size,
        editMs: distribution(edits),
        undoMs: distribution(undos),
        redoMs: distribution(redos),
        encodeMs,
        integrateMs,
        encodedBytes: encoded.byteLength,
      });
      snap(`document-${size}`);
      replica.destroy();
      replica.doc.destroy();
      store.destroy();
      store.doc.destroy();
      await gc();
      snap(`destroyed-still-referenced-${size}`);
    }
    out.documents = results;
    out.notes =
      "Engine document only, no renderer. Undo/redo timing includes the correctness assertion. Destroyed objects are still locally referenced at the GC snapshot. Same-process sizes have JIT/order effects; not device or production budgets.";
    report();
  },
);
async function data() {
  const brush = await brushP();
  const s = newStore();
  const updates = [s.encodeDiff()];
  const off = s.onUpdate((u) => updates.push(u));
  for (let i = 0; i < count; i++)
    s.transact("local", (tx) => tx.addOp(s.layerIds()[0], strokeOp(brush, {}, i), { brush }));
  off();
  s.destroy();
  s.doc.destroy();
  return updates;
}

it.runIf(scenario === "codec")("attributes native codec allocation and merge costs", async () => {
  await gc();
  snap("initial");
  const updates = await data();
  await gc();
  snap("raw-fixture");
  let peak = 0;
  const timer = setInterval(() => {
    peak = Math.max(peak, process.memoryUsage().rss);
  }, 5);
  try {
    let t = performance.now();
    const packed = await map(updates, packState);
    out.packMs = performance.now() - t;
    snap("after-pack");
    const backings = new Set(packed.map((p) => p.bytes.buffer));
    out.packed = {
      bytes: packed.reduce((n, p) => n + p.bytes.byteLength, 0),
      uniqueBackingBytes: [...backings].reduce((n, b) => n + b.byteLength, 0),
      streams: packed.length,
    };
    await gc();
    snap("pack-post-gc");
    t = performance.now();
    const raw = await map(packed, (p) => unpackState(p.codec, p.bytes));
    out.unpackMs = performance.now() - t;
    snap("after-unpack");
    await gc();
    snap("unpack-post-gc");
    const merges = [];
    for (const group of process.env.F6_GROUP
      ? [Number(process.env.F6_GROUP)]
      : [updates.length, 16, 64, 256]) {
      const cpu = process.cpuUsage();
      t = performance.now();
      const merged = grouped(raw, group);
      const ms = performance.now() - t;
      const doc = createInspectionDoc();
      const integrateAt = performance.now();
      Y.applyUpdate(doc, merged);
      const integrateMs = performance.now() - integrateAt;
      const encodeAt = performance.now();
      const encodedBytes = Y.encodeStateAsUpdate(doc).byteLength;
      const serializeMs = performance.now() - encodeAt;
      doc.destroy();
      expect(inspectDocumentState(merged)).toMatchObject({
        status: "valid",
        knownOperations: count,
      });
      const used = process.cpuUsage(cpu);
      merges.push({
        group,
        ms,
        integrateMs,
        serializeMs,
        encodedBytes,
        cpuMs: (used.user + used.system) / 1000,
        bytes: merged.byteLength,
      });
    }
    out.merges = merges;
    out.sampledPeakRss = peak;
  } finally {
    clearInterval(timer);
  }
  await gc();
  snap("post-work-post-gc");
  report();
});

it.runIf(scenario === "queue")("profiles synthetic offline sync queue processing", async () => {
  const store = newStore();
  const brush = await brushP();
  let posts = 0;
  const sync = new CanvasSync({
    store,
    projectId: "F6-synthetic",
    connection: null,
    mode: "solo",
    fetchImpl: async () => {
      posts++;
      return new Response(null, { status: 503 });
    },
  });
  sync.start(store.encodeStateVector());
  for (let i = 0; i < count; i++)
    store.transact("local", (tx) =>
      tx.addOp(store.layerIds()[0], strokeOp(brush, {}, i), { brush }),
    );
  const queued = () => {
    const q = (sync as unknown as { queue: Uint8Array[] }).queue;
    return { updates: q.length, bytes: q.reduce((n, u) => n + u.byteLength, 0) };
  };
  out.before = queued();
  const t = performance.now();
  await sync.flush();
  out.flushMs = performance.now() - t;
  out.after = queued();
  out.posts = posts;
  expect(store.ops(store.layerIds()[0])).toHaveLength(count);
  expect(sync.pending).toBe(true);
  await sync.dispose();
  store.destroy();
  store.doc.destroy();
  await gc();
  snap("after-dispose");
  report();
});

it.runIf(scenario === "lifecycle")(
  "profiles retained shared-document observers and undo",
  async () => {
    const seed = newStore();
    const doc = seed.doc;
    seed.destroy();
    // Version-specific counters are profiling evidence only; production uses documented unobserve APIs.
    const observers = () =>
      [doc.getMap("meta"), doc.getArray("layerOrder"), doc.getMap("layers")].map((t) => {
        const v = t as unknown as { _eH: { l: unknown[] }; _dEH: { l: unknown[] } };
        return { shallow: v._eH.l.length, deep: v._dEH.l.length };
      });
    await gc();
    snap("initial");
    out.before = observers();
    const t = performance.now();
    for (let i = 0; i < 100; i++) {
      const store = createDocStore(doc);
      store.onUpdate(() => {});
      store.destroy();
    }
    out.after = observers();
    out.cyclesMs = performance.now() - t;
    await gc();
    snap("after-100-destroyed-stores");
    const s = newStore();
    const brush = await brushP();
    for (let i = 0; i < 500; i++)
      s.transact("local", (tx) => tx.addOp(s.layerIds()[0], strokeOp(brush, {}, i), { brush }));
    let undos = 0;
    while (s.undo()) undos++;
    out.undo = {
      depth: UNDO_DEPTH,
      availableUndos: undos,
      remainingOperations: s.ops(s.layerIds()[0]).length,
      encodedBytes: s.encodeDiff().byteLength,
    };
    s.destroy();
    s.doc.destroy();
    doc.destroy();
    await gc();
    snap("documents-destroyed");
    report();
  },
);

it.runIf(scenario === "database")(
  "separates application and Mongo memory and explains history reads",
  async () => {
    const rs = await MongoMemoryReplSet.create({
      replSet: { count: 1, storageEngine: "wiredTiger" },
    });
    process.env.MONGODB_URI = rs.getUri();
    process.env.MONGODB_DB = "drawtogether_f6_audit";
    try {
      await connectDB();
      await CanvasUpdate.createCollection();
      await Promise.all([CanvasUpdate.syncIndexes(), Project.syncIndexes(), User.syncIndexes()]);
      out.mongoVersion = (await mongoose.connection.db!.admin().command({ buildInfo: 1 })).version;
      const mongoPid = (
        rs.servers[0] as unknown as {
          instanceInfo: { instance: { mongodProcess: { pid: number } } };
        }
      ).instanceInfo.instance.mongodProcess.pid;
      const processRss = () => ({
        appPid: process.pid,
        mongoPid,
        ps: execFileSync("ps", ["-o", "pid=,rss=,%cpu=", "-p", `${process.pid},${mongoPid}`], {
          encoding: "utf8",
        }).trim(),
      });
      await User.create({
        _id: new Types.ObjectId(USER),
        name: "Audit",
        email: "audit@example.com",
      });
      const roomId = new Types.ObjectId();
      const project = await Project.create({
        ownerId: USER,
        roomId,
        name: "Audit",
        canvasWidth: 2048,
        canvasHeight: 1536,
      });
      const updates = await data();
      const packed = await map(updates, packState);
      await runCanvasWrite("test-fixture", "F6 audit", () =>
        CanvasUpdate.insertMany(
          packed.map((p) => ({
            projectId: project._id,
            roomId,
            update: p.bytes,
            codec: p.codec,
            opIds: [],
          })),
        ),
      );
      await gc();
      snap("seeded");
      out.processBefore = processRss();
      out.query = await CanvasUpdate.find({ projectId: project._id })
        .sort({ _id: 1 })
        .select({ update: 1, opIds: 1, codec: 1, roomId: 1 })
        .lean()
        .explain("executionStats");
      const seed = Y.mergeUpdates(updates);
      await gc();
      snap("before-appends");
      out.processBeforeAppends = processRss();
      const brush = await brushP();
      const latencies: number[] = [];
      await Promise.all(
        Array.from({ length: Number(process.env.F6_CLIENTS ?? 4) }, async () => {
          const store = createDocStore();
          store.applyRemoteUpdate(seed);
          const sv = store.encodeStateVector();
          store.transact("local", (tx) =>
            tx.addOp(store.layerIds()[0], strokeOp(brush), { brush }),
          );
          const update = store.encodeDiff(sv);
          store.destroy();
          store.doc.destroy();
          const t = performance.now();
          await appendRoomUpdate({
            projectId: project._id,
            roomId,
            ownerId: new Types.ObjectId(USER),
            userId: USER,
            update,
            opIds: [],
          });
          latencies.push(performance.now() - t);
        }),
      );
      out.appendMs = latencies.sort((a, b) => a - b);
      snap("after-appends");
      out.processAfter = processRss();
      await gc();
      snap("after-gc");
      report();
    } finally {
      await mongoose.disconnect();
      await rs.stop();
    }
  },
);

/**
 * F6 production-readiness probe: players drawing at once on ONE host-owned room canvas
 * (impostor / relay shared canvas), through the real `appendRoomUpdate` path with the
 * owner gate, the history budget and update-path compaction. Local MongoDB only.
 * F6_PLAYERS players each send F6_STROKES strokes, one every ~F6_PACE_MS (jittered, 0 = burst),
 * onto a history seeded with F6_ROWS operations (+1 init row; packed unless F6_PACKED=0).
 * F6_EDGE_MARGIN > 0 lowers the stored-bytes budget to (seeded bytes + margin) so the run
 * crosses it: every refusal must be a clean 413 and memory must stay bounded.
 */
it.runIf(scenario === "hostroom")(
  "profiles concurrent players on one host-owned canvas: latency, growth, compaction, memory",
  async () => {
    const players = Number(process.env.F6_PLAYERS ?? 8);
    const strokes = Number(process.env.F6_STROKES ?? 30);
    const pace = Number(process.env.F6_PACE_MS ?? 2000);
    const margin = Number(process.env.F6_EDGE_MARGIN ?? 0);
    const packedSeed = process.env.F6_PACKED !== "0";
    Object.assign(out, { players, strokes, paceMs: pace, edgeMargin: margin, packedSeed });
    const rs = await MongoMemoryReplSet.create({
      replSet: { count: 1, storageEngine: "wiredTiger" },
    });
    process.env.MONGODB_URI = rs.getUri();
    process.env.MONGODB_DB = "drawtogether_f6_hostroom";
    const budget = { ...ROOM_HISTORY_BUDGET };
    try {
      await connectDB();
      await CanvasUpdate.createCollection();
      await Promise.all([CanvasUpdate.syncIndexes(), Project.syncIndexes(), User.syncIndexes()]);
      out.mongoVersion = (await mongoose.connection.db!.admin().command({ buildInfo: 1 })).version;
      const mongoPid = (
        rs.servers[0] as unknown as {
          instanceInfo: { instance: { mongodProcess: { pid: number } } };
        }
      ).instanceInfo.instance.mongodProcess.pid;
      const mongoRssKiB = () =>
        Number(
          execFileSync("ps", ["-o", "rss=", "-p", String(mongoPid)], { encoding: "utf8" }).trim(),
        );

      // The host (USER) owns the canvas; players are separate accounts drawing on it.
      await User.create({ _id: new Types.ObjectId(USER), name: "Host", email: "host@example.com" });
      const crowd = Array.from({ length: players }, () => new Types.ObjectId());
      await User.insertMany(
        crowd.map((_id, i) => ({ _id, name: `Player${i}`, email: `p${i}@example.com` })),
      );
      const roomId = new Types.ObjectId();
      const project = await Project.create({
        ownerId: USER,
        roomId,
        name: "Host room",
        canvasWidth: 2048,
        canvasHeight: 1536,
      });
      const projectId = project._id;

      const updates = await data();
      const seedRows = packedSeed
        ? (await map(updates, packState)).map((p) => ({ update: p.bytes, codec: p.codec }))
        : updates.map((u) => ({ update: Buffer.from(u) }));
      await runCanvasWrite("test-fixture", "F6 hostroom", () =>
        CanvasUpdate.insertMany(seedRows.map((r) => ({ projectId, roomId, opIds: [], ...r }))),
      );
      const seed = Y.mergeUpdates(updates);
      const history = async () => {
        const [h] = await CanvasUpdate.aggregate<{
          rows: number;
          bytes: number;
          compacted: number;
        }>([
          { $match: { projectId } },
          {
            $group: {
              _id: null,
              rows: { $sum: 1 },
              bytes: { $sum: { $binarySize: "$update" } },
              compacted: { $sum: { $cond: ["$compacted", 1, 0] } },
            },
          },
        ]);
        return h ?? { rows: 0, bytes: 0, compacted: 0 };
      };
      const start = await history();
      out.historyStart = start;
      if (margin > 0) ROOM_HISTORY_BUDGET.maxStoredBytes = start.bytes + margin;
      out.budget = { ...ROOM_HISTORY_BUDGET };
      out.compactAt = COMPACT_AT;

      // Each player keeps its own replica of the seeded canvas and sends one diff per stroke.
      const brush = await brushP();
      const replicas = crowd.map(() => {
        const store = createDocStore();
        store.applyRemoteUpdate(seed);
        return store;
      });

      await gc();
      snap("before-drawing");
      const mongoBefore = mongoRssKiB();
      let peakRss = 0;
      let peakHeap = 0;
      const MiB = (n: number) => Math.round(n / 1048576);
      // Each sample: history size plus app memory at that moment and the peaks since the last sample.
      const timeline: {
        t: number;
        rows: number;
        bytes: number;
        compacted: number;
        rssMiB: number;
        heapMiB: number;
        windowPeakRssMiB: number;
        windowPeakHeapMiB: number;
      }[] = [];
      let windowRss = 0;
      let windowHeap = 0;
      const t0 = performance.now();
      const memTimer = setInterval(() => {
        const m = process.memoryUsage();
        windowRss = Math.max(windowRss, m.rss);
        windowHeap = Math.max(windowHeap, m.heapUsed);
        peakRss = Math.max(peakRss, m.rss);
        peakHeap = Math.max(peakHeap, m.heapUsed);
      }, 5);
      const sample = async () => {
        const h = await history();
        const m = process.memoryUsage();
        timeline.push({
          t: Math.round(performance.now() - t0),
          rows: h.rows,
          bytes: h.bytes,
          compacted: h.compacted,
          rssMiB: MiB(m.rss),
          heapMiB: MiB(m.heapUsed),
          windowPeakRssMiB: MiB(Math.max(windowRss, m.rss)),
          windowPeakHeapMiB: MiB(Math.max(windowHeap, m.heapUsed)),
        });
        windowRss = 0;
        windowHeap = 0;
      };
      let sampling = true;
      const sampler = (async () => {
        while (sampling) {
          await sample();
          await new Promise((r) => setTimeout(r, 250));
        }
      })();

      const accepted: number[] = [];
      const refused: number[] = [];
      const unexpected: string[] = [];
      try {
        await Promise.all(
          crowd.map(async (player, p) => {
            const store = replicas[p];
            for (let i = 0; i < strokes; i++) {
              if (pace > 0) await new Promise((r) => setTimeout(r, pace * (0.5 + Math.random())));
              const sv = store.encodeStateVector();
              store.transact("local", (tx) =>
                tx.addOp(
                  store.layerIds()[0],
                  strokeOp(brush, { by: player.toString() }, p * 1000 + i),
                  { brush },
                ),
              );
              const update = store.encodeDiff(sv);
              const t = performance.now();
              try {
                await appendRoomUpdate({
                  projectId,
                  roomId,
                  ownerId: new Types.ObjectId(USER),
                  userId: player.toString(),
                  update,
                  opIds: [],
                });
                accepted.push(performance.now() - t);
              } catch (err) {
                if (
                  err instanceof ApiError &&
                  err.status === 413 &&
                  err.code === "CANVAS_HISTORY_TOO_LARGE"
                )
                  refused.push(performance.now() - t);
                else
                  unexpected.push(
                    err instanceof Error ? `${err.name}: ${err.message}` : String(err),
                  );
              }
            }
          }),
        );
      } finally {
        sampling = false;
        await sampler;
        clearInterval(memTimer);
      }
      out.wallMs = performance.now() - t0;
      snap("after-drawing");
      const end = await history();
      await sample();

      const distribution = (values: number[]) => {
        const v = [...values].sort((a, b) => a - b);
        const at = (q: number) => v[Math.min(v.length - 1, Math.floor(v.length * q))];
        return v.length
          ? { samples: v.length, p50: at(0.5), p95: at(0.95), p99: at(0.99), max: v.at(-1) }
          : { samples: 0 };
      };
      out.acceptedMs = distribution(accepted);
      out.refusedMs = distribution(refused);
      out.unexpected = unexpected;
      out.historyEnd = end;
      // A compaction is a drop in row count between samples (sampling can merge close ones).
      out.compactionsSeen = timeline.filter(
        (s, i) => i > 0 && s.rows < timeline[i - 1].rows,
      ).length;
      out.peakRows = Math.max(...timeline.map((s) => s.rows));
      out.peakStoredBytes = Math.max(...timeline.map((s) => s.bytes));
      out.timeline = timeline;
      // Where in the run memory peaked, and how big the history was then.
      const peakAt = timeline.reduce((a, b) => (b.windowPeakHeapMiB > a.windowPeakHeapMiB ? b : a));
      out.heapPeakSample = peakAt;
      const firstCompacted = timeline.find((s) => s.compacted > 0);
      const phase = (rows: (s: (typeof timeline)[number]) => boolean) => {
        const xs = timeline.filter(rows);
        return xs.length
          ? {
              samples: xs.length,
              maxWindowPeakHeapMiB: Math.max(...xs.map((s) => s.windowPeakHeapMiB)),
              maxWindowPeakRssMiB: Math.max(...xs.map((s) => s.windowPeakRssMiB)),
            }
          : { samples: 0 };
      };
      out.memoryBeforeFirstCompaction = phase((s) => !firstCompacted || s.t < firstCompacted.t);
      out.memoryAfterFirstCompaction = phase((s) => !!firstCompacted && s.t >= firstCompacted.t);
      out.peakRss = peakRss;
      out.peakHeapUsed = peakHeap;
      out.mongoRssKiB = { before: mongoBefore, after: mongoRssKiB() };

      // Correctness: every accepted stroke is in the stored canvas, nothing else.
      const state = await canvasState({ _id: projectId, roomId });
      const check = createDocStore();
      check.applyRemoteUpdate(state);
      const ops = check.layerIds().reduce((n, l) => n + check.ops(l).length, 0);
      out.storedOps = ops;
      out.expectedOps = count + accepted.length;
      check.destroy();
      check.doc.destroy();
      for (const r of replicas) {
        r.destroy();
        r.doc.destroy();
      }
      await gc();
      snap("after-gc");
      out.notes =
        "Synthetic local run (in-memory replica set, one process, no network, no Vercel). Accepted latency includes owner-gate retries and any update-path compaction that append triggered. Compactions are inferred from 250 ms row-count samples. Not a production capacity figure.";
      report();

      expect(unexpected).toEqual([]);
      expect(ops).toBe(count + accepted.length);
      expect(accepted.length + refused.length).toBe(players * strokes);
      // Without a lowered budget, refusals are expected only once the history nears the budget.
      if (
        margin === 0 &&
        (out.peakStoredBytes as number) < ROOM_HISTORY_BUDGET.maxStoredBytes - 50_000
      )
        expect(refused).toEqual([]);
    } finally {
      Object.assign(ROOM_HISTORY_BUDGET, budget);
      await mongoose.disconnect();
      await rs.stop();
    }
  },
);
