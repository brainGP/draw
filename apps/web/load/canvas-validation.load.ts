/** Finite C2-A resource samples, not production budgets or a capacity sign-off.
 * npm run test:load -w web -- load/canvas-validation.load.ts
 * Uses a real throw-away mongod replica set; no Redis or Next server is needed.
 */
import { writeFileSync } from "node:fs";
import mongoose, { Types } from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { createDocStore, inspectDocumentState } from "@drawtogether/engine";
import { brushP, newStore, strokeOp, USER } from "../../../packages/engine/test/fixtures/doc";
import { connectDB } from "@/lib/db/connect";
import { appendRoomUpdate } from "@/lib/sync/canvas-store";
import { packState, unpackState } from "@/lib/sync/codec";
// These imports seed/read fixtures in our isolated test database; app writes still use the store.
// eslint-disable-next-line no-restricted-imports -- Vitest-only fixture context, refused outside tests.
import { runCanvasWrite } from "@/lib/sync/canvas-write-guard";
// eslint-disable-next-line no-restricted-imports -- Isolated persistence fixture/verification only.
import { CanvasUpdate } from "@/models/CanvasUpdate";
import { Project } from "@/models/Project";
import { User } from "@/models/User";

vi.mock("server-only", () => ({}));

let rs: MongoMemoryReplSet;
let mongoVersion: string;
beforeAll(async () => {
  rs = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: "wiredTiger" } });
  process.env.MONGODB_URI = rs.getUri();
  process.env.MONGODB_DB = "drawtogether_c2_measurement";
  await connectDB();
  mongoVersion = (await mongoose.connection.db!.admin().command({ buildInfo: 1 })).version;
  // Same reviewed model indexes as integration tests, only on this throw-away database.
  await CanvasUpdate.createCollection();
  await Promise.all([CanvasUpdate.syncIndexes(), Project.syncIndexes(), User.syncIndexes()]);
  await User.create({
    _id: new Types.ObjectId(USER),
    name: "Measurement",
    email: "measure@example.com",
  });
});
afterAll(async () => {
  await mongoose.disconnect();
  await rs?.stop();
});

it("measures history materialization and concurrent transactional appends", async () => {
  const brush = await brushP();
  const samples: Record<string, unknown>[] = [];
  for (const operations of [100, 1000, 5000]) {
    const store = newStore();
    for (let i = 1; i < 64; i++)
      store.transact("local", (tx) => tx.addLayer({ name: `L${i}`, createdBy: USER }));
    const ids = store.layerIds();
    const updates = [store.encodeDiff()];
    const off = store.onUpdate((u, remote) => {
      if (!remote) updates.push(u);
    });
    for (let i = 0; i < operations; i++)
      store.transact("local", (tx) =>
        tx.addOp(ids[i % ids.length], strokeOp(brush, {}, i), { brush }),
      );
    off();
    const packed = await Promise.all(updates.map(packState));
    const startCpu = process.cpuUsage();
    const start = performance.now();
    const raw = await Promise.all(packed.map((r) => unpackState(r.codec, r.bytes)));
    const unpackMs = performance.now() - start;
    const mergeStart = performance.now();
    const merged = Y.mergeUpdates(raw);
    const mergeMs = performance.now() - mergeStart;
    const inspectStart = performance.now();
    expect(inspectDocumentState(merged)).toMatchObject({
      status: "valid",
      layers: 64,
      knownOperations: operations,
    });
    const inspectMs = performance.now() - inspectStart;
    const cpu = process.cpuUsage(startCpu);

    const roomId = new Types.ObjectId();
    const project = await Project.create({
      ownerId: USER,
      roomId,
      name: "Measurement",
      canvasWidth: 2048,
      canvasHeight: 1536,
    });
    await runCanvasWrite("test-fixture", "resource-measurement", () =>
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
    const devices = Array.from({ length: 4 }, () => {
      const s = createDocStore();
      s.applyRemoteUpdate(merged);
      const sv = s.encodeStateVector();
      s.transact("local", (tx) => tx.addOp(ids[0], strokeOp(brush), { brush }));
      const update = s.encodeDiff(sv);
      s.destroy();
      s.doc.destroy();
      return update;
    });
    const appendStart = performance.now();
    const gateBefore = (await User.findById(USER).lean())!.entitlementGate ?? 0;
    const appendLatenciesMs: number[] = [];
    await Promise.all(
      devices.map(async (update) => {
        const sentAt = performance.now();
        await appendRoomUpdate({
          projectId: project._id,
          roomId,
          ownerId: new Types.ObjectId(USER),
          userId: USER,
          update,
          opIds: [],
        });
        appendLatenciesMs.push(performance.now() - sentAt);
      }),
    );
    const concurrentAppendMs = performance.now() - appendStart;
    expect((await User.findById(USER).lean())!.entitlementGate).toBe(gateBefore + 4);
    const persisted = await CanvasUpdate.find({ projectId: project._id }).sort({ _id: 1 });
    expect(persisted).toHaveLength(updates.length + 4);
    const persistedState = Y.mergeUpdates(
      await Promise.all(
        persisted.map((r) => (r.codec ? unpackState(r.codec, r.update) : r.update)),
      ),
    );
    expect(inspectDocumentState(persistedState)).toMatchObject({
      status: "valid",
      layers: 64,
      knownOperations: operations + 4,
    });
    samples.push({
      operations,
      historyRows: updates.length,
      compressedBytes: packed.reduce((n, p) => n + p.bytes.byteLength, 0),
      decompressedBytes: raw.reduce((n, p) => n + p.byteLength, 0),
      mergedBytes: merged.byteLength,
      unpackMs,
      mergeMs,
      inspectMs,
      materializationCpuMs: (cpu.user + cpu.system) / 1000,
      concurrentAppendMs,
      appendLatenciesMs: appendLatenciesMs.sort((a, b) => a - b),
      heapUsedBytes: process.memoryUsage().heapUsed,
      rssBytes: process.memoryUsage().rss,
    });
    store.destroy();
    store.doc.destroy();
  }
  const result = {
    mongoVersion,
    samples,
    productionBudgets: "NOT VERIFIED",
    notes:
      "Single samples; includes test-runner memory. No GC/soak or production acceptance limits.",
  };
  console.log(JSON.stringify(result, null, 2));
  if (process.env.LOAD_OUT) writeFileSync(process.env.LOAD_OUT, JSON.stringify(result, null, 2));
});
