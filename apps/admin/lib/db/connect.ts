import "server-only";
import mongoose from "mongoose";
import { serverEnv } from "@/lib/env";

// This is a separate process/deployment. Never inherit the public app's dev index creation.
mongoose.set("strictQuery", true);
mongoose.set("sanitizeFilter", true);
mongoose.set("autoCreate", false);
mongoose.set("autoIndex", false);
type Cache = { conn: typeof mongoose | null; promise: Promise<typeof mongoose> | null };
const host = globalThis as typeof globalThis & { __adminMongoose?: Cache };
const cache = (host.__adminMongoose ??= { conn: null, promise: null });

export async function connectAdminDB(): Promise<typeof mongoose> {
  if (cache.conn) return cache.conn;
  if (!cache.promise) {
    const env = serverEnv();
    cache.promise = mongoose
      .connect(env.MONGODB_URI, {
        dbName: env.MONGODB_DB,
        maxPoolSize: env.MONGODB_MAX_POOL_SIZE,
        serverSelectionTimeoutMS: 5000,
        autoCreate: false,
        autoIndex: false,
      })
      .catch((error: unknown) => {
        cache.promise = null;
        throw error;
      });
  }
  cache.conn = await cache.promise;
  return cache.conn;
}
