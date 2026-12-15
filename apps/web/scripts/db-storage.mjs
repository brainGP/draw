#!/usr/bin/env node
/**
 * READ-ONLY report on how much space canvases take and what the daily clean-up would save.
 *
 *   npm run db:storage
 *
 * Reads the database named by MONGODB_DB (MONGODB_URI). Never writes, never prints the
 * connection string or any drawing, name or email: only sizes and counts. The estimate packs
 * up to 50 room canvases in memory (merge, drop deleted content, zstd) and changes nothing.
 */
import { promisify } from "node:util";
import * as zlib from "node:zlib";
import mongoose from "mongoose";
import * as Y from "yjs";

const uri = process.env.MONGODB_URI;
const dbName = process.env.MONGODB_DB;
if (!uri || !dbName) {
  console.error("MONGODB_URI and MONGODB_DB must both be set.");
  process.exit(1);
}
const DAY = 24 * 60 * 60 * 1000;
const now = Date.now();
const mb = (n) => `${(n / 1024 / 1024).toFixed(1)} MB`;
const zstd = typeof zlib.zstdCompress === "function" ? promisify(zlib.zstdCompress) : null;
const zstdOpen = typeof zlib.zstdDecompress === "function" ? promisify(zlib.zstdDecompress) : null;
const brOpen = promisify(zlib.brotliDecompress);
const bytes = (b) => (b?.buffer ? new Uint8Array(b.buffer) : new Uint8Array(b));

let conn;
try {
  conn = await mongoose
    .createConnection(uri, {
      dbName,
      autoIndex: false,
      autoCreate: false,
      readPreference: "secondaryPreferred",
      serverSelectionTimeoutMS: 10_000,
    })
    .asPromise();
  const db = conn.db;
  console.log(`Database "${dbName}" (read-only report)`);
  for (const name of ["canvasupdates", "canvasdocs", "projects", "rooms", "users"]) {
    const [s] = await db
      .collection(name)
      .aggregate([{ $collStats: { storageStats: {} } }])
      .toArray()
      .catch(() => [null]);
    const st = s?.storageStats;
    console.log(
      st
        ? `  ${name.padEnd(14)} ${String(st.count).padStart(8)} docs  data ${mb(st.size)}  on disk ${mb(st.storageSize)}  indexes ${mb(st.totalIndexSize)}`
        : `  ${name.padEnd(14)} (no stats)`,
    );
  }
  const projects = db.collection("projects");
  const roomCanvas = { roomId: { $type: "objectId" } };
  const counts = {
    roomCanvasesOpen: await projects.countDocuments({
      ...roomCanvas,
      roomClosedAt: null,
      archivedAt: null,
    }),
    roomCanvasesClosed: await projects.countDocuments({
      ...roomCanvas,
      roomClosedAt: { $type: "date" },
    }),
    packable: await projects.countDocuments({
      ...roomCanvas,
      archivedAt: null,
      roomClosedAt: { $type: "date" },
      updatedAt: { $lt: new Date(now - 30 * DAY) },
    }),
    packed: await projects.countDocuments({ ...roomCanvas, archivedAt: { $type: "date" } }),
    trashOver30Days: await projects.countDocuments({
      deletedAt: { $type: "date", $lt: new Date(now - 30 * DAY) },
    }),
    soloQuietMonth: await db.collection("canvasdocs").countDocuments({
      packedAt: null,
      updatedAt: { $lt: new Date(now - 30 * DAY) },
    }),
  };
  console.log("Canvases:");
  for (const [k, v] of Object.entries(counts)) console.log(`  ${k.padEnd(20)} ${v}`);

  // Estimate on a sample of room canvases quiet for a month (any, closed or not).
  const sample = await db
    .collection("canvasupdates")
    .aggregate([
      { $match: { createdAt: { $lt: new Date(now - 30 * DAY) } } },
      { $group: { _id: "$projectId" } },
      { $limit: 50 },
    ])
    .toArray();
  let before = 0;
  let after = 0;
  for (const { _id } of sample) {
    const rows = await db
      .collection("canvasupdates")
      .find({ projectId: _id })
      .sort({ _id: 1 })
      .toArray();
    const parts = [];
    for (const r of rows) {
      const b = bytes(r.update);
      before += b.byteLength;
      parts.push(
        r.codec === "zstd" && zstdOpen
          ? new Uint8Array(await zstdOpen(b))
          : r.codec === "br"
            ? new Uint8Array(await brOpen(b))
            : b,
      );
    }
    const doc = new Y.Doc({ gc: true });
    Y.applyUpdate(doc, parts.length === 1 ? parts[0] : Y.mergeUpdates(parts));
    const lean = Y.encodeStateAsUpdate(doc);
    doc.destroy();
    after += zstd ? (await zstd(lean)).byteLength : lean.byteLength;
  }
  if (sample.length) {
    console.log(
      `Packing estimate on ${sample.length} canvases: ${mb(before)} → ${mb(after)} (${before ? Math.round((1 - after / before) * 100) : 0}% smaller)`,
    );
  } else {
    console.log("Packing estimate: no room canvas quiet for a month yet.");
  }
} catch (err) {
  const msg = String(err?.message ?? err).replace(/mongodb(\+srv)?:\/\/\S+/g, "<uri>");
  console.error(`FAILED: ${err?.name ?? "Error"}: ${msg}`);
  process.exitCode = 1;
} finally {
  await conn?.close();
}
