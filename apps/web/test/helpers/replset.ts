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
import { User } from "@/models/User";

/**
 * Isolated single-node replica set (transactions need one) for service/API tests.
 * Points the app's own connectDB() at it via env, so production code paths are exercised.
 * Never touches Atlas: the URI is a random local port.
 */
export async function startReplSet(dbName = "drawtogether_test") {
  const rs = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: "wiredTiger" },
  });
  process.env.MONGODB_URI = rs.getUri();
  process.env.MONGODB_DB = dbName;
  const { connectDB } = await import("@/lib/db/connect");
  await connectDB();
  await Promise.all([
    User.syncIndexes(),
    Project.syncIndexes(),
    Session.syncIndexes(),
    ProjectOpen.syncIndexes(),
    // Room collections are never created automatically (models set autoCreate: false).
    Room.createCollection().then(() => Room.syncIndexes()),
    CanvasUpdate.createCollection().then(() => CanvasUpdate.syncIndexes()),
    CanvasDoc.createCollection(),
    RoomLive.createCollection().then(() => RoomLive.syncIndexes()),
    RoomPresence.createCollection().then(() => RoomPresence.syncIndexes()),
  ]);
  return {
    async reset() {
      await Promise.all([
        User.deleteMany({}),
        Project.deleteMany({}),
        Session.deleteMany({}),
        ProjectOpen.deleteMany({}),
        Room.deleteMany({}),
        CanvasUpdate.deleteMany({}),
        CanvasDoc.deleteMany({}),
        RoomLive.deleteMany({}),
        RoomPresence.deleteMany({}),
      ]);
      const db = mongoose.connection.db!;
      for (const c of await db.listCollections({}, { nameOnly: true }).toArray()) {
        if (c.name.startsWith("thumbnails.")) await db.collection(c.name).deleteMany({});
      }
    },
    async stop() {
      await mongoose.disconnect();
      await rs.stop();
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
