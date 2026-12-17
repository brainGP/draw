import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { CanvasDoc } from "@/models/CanvasDoc";
import { CanvasUpdate } from "@/models/CanvasUpdate";
import { Project } from "@/models/Project";
import { Room } from "@/models/Room";
import { RoomLive } from "@/models/RoomLive";
import { RoomPresence } from "@/models/RoomPresence";
import { ProjectOpen } from "@/models/ProjectOpen";
import { Session } from "@/models/Session";
import { Subscription } from "@/models/Subscription";
import { User } from "@/models/User";
import { Job } from "@/models/Job";
import { Reminder } from "@/models/Reminder";
import {
  currentCanvasWrite,
  runCanvasWrite,
  type CanvasWriteContext,
} from "@/lib/sync/canvas-write-guard";
import { startTestRedis, type TestRedis } from "./redis";

/**
 * Every write command on stored canvas state seen in this test file, with the canvas-store
 * write context it ran in (null: outside the store). Recorded from the driver's command
 * monitoring, so it also sees raw driver writes that skip Mongoose hooks. `stop()` fails the
 * file if any write ran outside the store; tests that provoke one on purpose take it out
 * with `takeCanvasWrites`.
 */
export type CanvasWriteRecord = {
  command: string;
  collection: string;
  ctx: CanvasWriteContext | null;
};
const canvasWrites: CanvasWriteRecord[] = [];
const CANVAS_COLLECTIONS = new Set(["canvasdocs", "canvasupdates"]);
const WRITE_COMMANDS = new Set(["insert", "update", "delete", "findAndModify"]);

export function takeCanvasWrites(): CanvasWriteRecord[] {
  return canvasWrites.splice(0);
}

function recordCanvasWrite(e: { commandName: string; command: Record<string, unknown> }) {
  let collection: unknown = null;
  if (WRITE_COMMANDS.has(e.commandName)) collection = e.command[e.commandName];
  else if (e.commandName === "aggregate") {
    const pipeline = (e.command.pipeline ?? []) as Record<string, unknown>[];
    for (const stage of pipeline) {
      const target = (stage.$out ?? stage.$merge) as unknown;
      const into =
        typeof target === "string"
          ? target
          : ((target as { into?: unknown; coll?: unknown })?.into ??
            (target as { coll?: unknown })?.coll);
      if (typeof into === "string" && CANVAS_COLLECTIONS.has(into)) collection = into;
    }
  }
  if (typeof collection !== "string" || !CANVAS_COLLECTIONS.has(collection)) return;
  canvasWrites.push({ command: e.commandName, collection, ctx: currentCanvasWrite() ?? null });
}

/** Writes canvas test fixtures (allowed only in tests). */
export function canvasFixture<T>(body: () => T | PromiseLike<T>): Promise<Awaited<T>> {
  return runCanvasWrite("test-fixture", "fixture", body);
}

/**
 * Isolated single-node replica set (transactions need one) for service/API tests, and a
 * throw-away Redis next to it (live strokes and presence). Points the app's own connectDB()
 * and realtime bus at them via env, so production code paths are exercised. Never touches
 * Atlas or a real Redis: both are random local ports. TEST_REDIS=memory uses the
 * in-process transport instead (for machines without redis-server).
 */
export async function startReplSet(dbName = "drawtogether_test") {
  const [rs, redis] = await Promise.all([
    MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: "wiredTiger" } }),
    process.env.TEST_REDIS === "memory" ? null : startTestRedis(),
  ]);
  process.env.REDIS_URL = redis?.url ?? "memory:";
  process.env.REDIS_PREFIX = `t${Math.random().toString(36).slice(2, 10)}:`;
  process.env.MONGODB_URI = rs.getUri();
  process.env.MONGODB_DB = dbName;
  const { connectDB } = await import("@/lib/db/connect");
  await connectDB();
  mongoose.connection.getClient().on("commandStarted", recordCanvasWrite);
  await Promise.all([
    User.syncIndexes(),
    Project.syncIndexes(),
    Session.syncIndexes(),
    ProjectOpen.syncIndexes(),
    Subscription.syncIndexes(),
    // Room collections are never created automatically (models set autoCreate: false).
    Room.createCollection().then(() => Room.syncIndexes()),
    CanvasUpdate.createCollection().then(() => CanvasUpdate.syncIndexes()),
    CanvasDoc.createCollection(),
    RoomLive.createCollection().then(() => RoomLive.syncIndexes()),
    RoomPresence.createCollection().then(() => RoomPresence.syncIndexes()),
  ]);
  return {
    /** The test Redis (null with TEST_REDIS=memory). */
    redis: redis as TestRedis | null,
    async reset() {
      await Promise.all([
        User.deleteMany({}),
        Project.deleteMany({}),
        Session.deleteMany({}),
        ProjectOpen.deleteMany({}),
        Room.deleteMany({}),
        canvasFixture(() => CanvasUpdate.deleteMany({})),
        canvasFixture(() => CanvasDoc.deleteMany({})),
        RoomLive.deleteMany({}),
        RoomPresence.deleteMany({}),
        Reminder.deleteMany({}),
        Job.deleteMany({}),
        Subscription.deleteMany({}),
      ]);
      const db = mongoose.connection.db!;
      for (const c of await db.listCollections({}, { nameOnly: true }).toArray()) {
        if (c.name.startsWith("thumbnails.")) await db.collection(c.name).deleteMany({});
      }
    },
    async stop() {
      const outside = takeCanvasWrites().filter((w) => !w.ctx);
      await mongoose.disconnect();
      const g = globalThis as { __dtRoomBus?: { close(): Promise<void> } };
      await g.__dtRoomBus?.close();
      delete g.__dtRoomBus;
      await rs.stop();
      await redis?.dispose();
      if (outside.length > 0) {
        throw new Error(
          `Canvas state written outside lib/sync/canvas-store.ts: ${JSON.stringify(outside)}`,
        );
      }
    },
  };
}

export async function makeUser(name = "Ada", projectCount = 0) {
  const u = await User.create({
    name,
    email: `${name.toLowerCase()}-${new mongoose.Types.ObjectId()}@example.com`,
    projectCount,
  });
  return u._id.toString();
}

/** Smallest valid PNG / WebP signatures for upload tests. */
export const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0,
]);
export const WEBP_BYTES = new Uint8Array([
  ...new TextEncoder().encode("RIFF"),
  0x10,
  0,
  0,
  0,
  ...new TextEncoder().encode("WEBPVP8 "),
  0,
  0,
]);
