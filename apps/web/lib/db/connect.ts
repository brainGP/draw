import "server-only";
import mongoose from "mongoose";
import { serverEnv } from "@/lib/env";

// Applied once, before any model is compiled.
mongoose.set("strictQuery", true);
// Treat user-supplied objects in filters as literals ($-operators are rejected).
mongoose.set("sanitizeFilter", true);

type Cache = { conn: typeof mongoose | null; promise: Promise<typeof mongoose> | null };

// Reuse one connection across hot reloads (dev) and warm serverless invocations (prod).
const globalForMongoose = globalThis as typeof globalThis & { __mongoose?: Cache };
const cache: Cache = (globalForMongoose.__mongoose ??= { conn: null, promise: null });

/** Returns a connected Mongoose instance, connecting on first use. */
export async function connectDB(): Promise<typeof mongoose> {
  if (cache.conn) return cache.conn;
  if (!cache.promise) {
    const { MONGODB_URI, MONGODB_DB, MONGODB_MAX_POOL_SIZE } = serverEnv();
    cache.promise = mongoose
      .connect(MONGODB_URI, {
        dbName: MONGODB_DB,
        maxPoolSize: MONGODB_MAX_POOL_SIZE,
        serverSelectionTimeoutMS: 5_000,
        // Index builds only create indexes on this app's own collections; never in prod
        // automatically, to avoid surprise builds on large collections.
        autoIndex: process.env.NODE_ENV !== "production",
        // Tests check that every canvas-state write comes from the canvas store
        // (test/helpers/replset.ts); off everywhere else.
        monitorCommands: process.env.VITEST === "true",
      })
      .catch((err: unknown) => {
        cache.promise = null; // allow a retry on the next request
        throw err;
      });
  }
  cache.conn = await cache.promise;
  return cache.conn;
}

/** Lightweight connectivity check: returns round-trip ms or throws. */
export async function pingDB(): Promise<number> {
  const m = await connectDB();
  const start = performance.now();
  await m.connection.db!.admin().command({ ping: 1 });
  return Math.round(performance.now() - start);
}
