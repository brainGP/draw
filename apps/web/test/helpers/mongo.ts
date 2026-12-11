import mongoose from "mongoose";
import { MongoMemoryServer } from "mongodb-memory-server";

/** Spins up a throwaway in-memory MongoDB for a test file. Never touches Atlas. */
export async function startMemoryMongo() {
  const server = await MongoMemoryServer.create();
  mongoose.set("strictQuery", true);
  mongoose.set("sanitizeFilter", true);
  await mongoose.connect(server.getUri(), { dbName: "drawtogether_test" });
  await mongoose.connection.syncIndexes();
  return {
    ensureConnected: async () => mongoose,
    connection: mongoose.connection,
    async stop() {
      await mongoose.disconnect();
      await server.stop();
    },
  };
}
