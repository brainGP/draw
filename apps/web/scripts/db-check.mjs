#!/usr/bin/env node
/**
 * READ-ONLY MongoDB connectivity check for your real cluster (Atlas).
 * Reads MONGODB_URI / MONGODB_DB from apps/web/.env.local (via `npm run db:check`).
 * It only pings and lists collection names. It never writes, creates indexes, or deletes.
 */
import mongoose from "mongoose";

const uri = process.env.MONGODB_URI;
const dbName = process.env.MONGODB_DB || "drawtogether";
if (!uri) {
  console.error("MONGODB_URI is not set. Copy apps/web/.env.example to apps/web/.env.local first.");
  process.exit(1);
}

const redacted = uri.replace(/\/\/([^@/]+)@/, "//***:***@");
console.log(`Connecting to ${redacted} (database "${dbName}") …`);

try {
  const conn = await mongoose
    .createConnection(uri, {
      dbName,
      autoIndex: false,
      autoCreate: false,
      serverSelectionTimeoutMS: 8000,
    })
    .asPromise();
  const t0 = performance.now();
  await conn.db.admin().command({ ping: 1 });
  const ms = Math.round(performance.now() - t0);
  const hello = await conn.db.admin().command({ hello: 1 });
  const collections = (await conn.db.listCollections({}, { nameOnly: true }).toArray()).map(
    (c) => c.name,
  );
  console.log(`OK  ping ${ms} ms`);
  console.log(`    replica set: ${hello.setName ?? "(none: transactions unavailable!)"}`);
  console.log(
    `    collections in "${dbName}": ${collections.length ? collections.sort().join(", ") : "(none yet)"}`,
  );
  await conn.close();
} catch (err) {
  console.error(`FAILED  ${err instanceof Error ? err.message : String(err)}`);
  console.error("Check: IP access list in Atlas, user/password, and that the URI is correct.");
  process.exit(1);
}
