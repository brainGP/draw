#!/usr/bin/env node
/**
 * Explicitly approved room expiry refresh. Dry run by default; never revives expired rooms.
 * Missing, null, malformed expiry and unknown statuses are skipped for manual assessment.
 * Only expiresAt changes; $max also preserves activity refreshes committed during the run.
 * Never execute --apply against production without separate explicit approval.
 */
import mongoose from "mongoose";
import { FREE_LIMITS, PRO_LIMITS, PAID_PLANS } from "../lib/billing/plan-limits.mjs";
import { ROOM_IDLE_BY_STATUS, resetEligibility, roomExpiryFor } from "./room-expiry-rules.mjs";
const args = new Set(process.argv.slice(2));
const apply = args.has("--apply");
const uri = process.env.MONGODB_URI;
const dbName = process.env.MONGODB_DB;
if (!uri || !dbName) {
  console.error("MONGODB_URI and MONGODB_DB must both be set.");
  process.exit(1);
}
if (dbName === "draw" && !args.has("--allow-db=draw")) {
  console.error(
    `Refusing to touch database "${dbName}" (protected). Pass --allow-db=${dbName} if you really mean it.`,
  );
  process.exit(2);
}
console.log(`Database "${dbName}" (${apply ? "APPLY" : "dry run"})`);
let conn;
try {
  conn = await mongoose
    .createConnection(uri, {
      dbName,
      autoIndex: false,
      autoCreate: false,
      serverSelectionTimeoutMS: 10_000,
    })
    .asPromise();
  const rooms = conn.db.collection("rooms");
  const now = Date.now();
  const eligible = resetEligibility(now);
  const byStatus = await rooms
    .aggregate([
      { $match: eligible },
      { $group: { _id: "$status", rooms: { $sum: 1 } } },
      { $sort: { _id: 1 } },
    ])
    .toArray();
  for (const s of byStatus) console.log(`  ${s._id}: ${s.rooms} eligible rooms`);
  const skipped = await rooms.countDocuments({ $nor: [eligible] });
  console.log(`  ${skipped} rooms skipped (expired, missing/malformed expiry or unknown status)`);
  // Informational only: never change room counts or hardcode a Free cap for Pro hosts.
  const hosts = await rooms
    .aggregate([
      {
        $match: {
          status: { $in: ["lobby", "live", "paused"] },
          expiresAt: { $type: "date", $gt: new Date(now) },
        },
      },
      { $group: { _id: "$hostId", open: { $sum: 1 } } },
      { $lookup: { from: "users", localField: "_id", foreignField: "_id", as: "owner" } },
      { $set: { billing: { $arrayElemAt: ["$owner.billing", 0] } } },
      {
        $set: {
          cap: {
            $cond: [
              {
                $and: [
                  { $in: ["$billing.plan", [...PAID_PLANS]] },
                  { $eq: [{ $type: "$billing.proUntil" }, "date"] },
                  { $gt: ["$billing.proUntil", new Date(now)] },
                ],
              },
              PRO_LIMITS.openRooms,
              FREE_LIMITS.openRooms,
            ],
          },
        },
      },
      { $match: { $expr: { $gte: ["$open", "$cap"] } } },
      { $group: { _id: "$cap", hosts: { $sum: 1 } } },
    ])
    .toArray();
  for (const h of hosts) console.log(`  ${h.hosts} hosts at their configured ${h._id}-room limit`);
  if (apply) {
    let changed = 0;
    for (const status of Object.keys(ROOM_IDLE_BY_STATUS)) {
      const result = await rooms.updateMany(
        { ...eligible, status },
        { $max: { expiresAt: roomExpiryFor(status, now) } },
      );
      changed += result.modifiedCount;
    }
    console.log(`Done: ${changed} eligible rooms changed; skipped rooms preserved.`);
  } else console.log("Dry run: nothing changed.");
} catch (err) {
  const msg = String(err?.message ?? err).replace(/mongodb(\+srv)?:\/\/\S+/g, "<uri>");
  console.error(`FAILED: ${err?.name ?? "Error"}: ${msg}`);
  process.exitCode = 1;
} finally {
  await conn?.close();
}
