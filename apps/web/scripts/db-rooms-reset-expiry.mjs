#!/usr/bin/env node
/**
 * One time, before the rooms TTL index is created: every room's close time starts again from
 * now under today's rules (waiting 24 h, started 30 days, ended 7 days), as if each room had
 * just been used. Rooms past an older close time are not deleted: they get a new one too.
 *
 *   npm run db:rooms:reset-expiry                    # dry run: counts only, changes nothing
 *   npm run db:rooms:reset-expiry -- --apply         # sets the new close times
 *
 * Safety:
 *  - Changes one field, `expiresAt`, on rooms. Nothing else: no status, no canvas, no history.
 *  - Every new close time is in the future, so nothing is deleted by it; running it again
 *    only starts the clocks from that moment.
 *  - Refuses the database named "draw" (production) unless `--allow-db=draw` is passed too.
 *  - Prints counts only: never names, codes, emails or the connection string.
 */
import mongoose from "mongoose";
import { ROOM_IDLE_BY_STATUS, roomExpiryFor } from "./room-expiry-rules.mjs";

const PROTECTED = new Set(["draw"]);
const MAX_OPEN_ROOMS_PER_HOST = 5;
const args = new Set(process.argv.slice(2));
const apply = args.has("--apply");
const uri = process.env.MONGODB_URI;
const dbName = process.env.MONGODB_DB;

if (!uri || !dbName) {
  console.error("MONGODB_URI and MONGODB_DB must both be set.");
  process.exit(1);
}
if (PROTECTED.has(dbName) && !args.has(`--allow-db=${dbName}`)) {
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
  const byStatus = await rooms
    .aggregate([
      {
        $group: {
          _id: "$status",
          rooms: { $sum: 1 },
          pastCloseTime: {
            $sum: {
              $cond: [
                {
                  $or: [
                    { $ne: [{ $type: "$expiresAt" }, "date"] },
                    { $lte: ["$expiresAt", new Date(now)] },
                  ],
                },
                1,
                0,
              ],
            },
          },
        },
      },
      { $sort: { _id: 1 } },
    ])
    .toArray();
  if (byStatus.length === 0) console.log("  no rooms");
  for (const s of byStatus) {
    console.log(
      `  ${String(s._id).padEnd(8)} ${String(s.rooms).padStart(6)} rooms, ${s.pastCloseTime} past their old close time → close ${roomExpiryFor(s._id, now).toISOString()}`,
    );
  }
  // Rooms past their old close time come back (open, listed, counted in the host's limit).
  const hosts = await rooms
    .aggregate([
      { $match: { status: { $ne: "ended" } } },
      { $group: { _id: "$hostId", open: { $sum: 1 } } },
      { $match: { open: { $gte: MAX_OPEN_ROOMS_PER_HOST } } },
      { $count: "hosts" },
    ])
    .toArray();
  console.log(
    `  hosts who will be at the ${MAX_OPEN_ROOMS_PER_HOST}-open-room limit afterwards: ${hosts[0]?.hosts ?? 0} (they can close rooms from their cards)`,
  );

  if (apply) {
    let changed = 0;
    const known = Object.keys(ROOM_IDLE_BY_STATUS);
    for (const status of known) {
      const r = await rooms.updateMany(
        { status },
        { $set: { expiresAt: roomExpiryFor(status, now) } },
      );
      changed += r.modifiedCount;
    }
    const other = await rooms.updateMany(
      { status: { $nin: known } },
      { $set: { expiresAt: roomExpiryFor(null, now) } },
    );
    changed += other.modifiedCount;
    const left = await rooms.countDocuments({
      $or: [{ expiresAt: { $not: { $type: "date" } } }, { expiresAt: { $lte: new Date() } }],
    });
    console.log(
      `Done: ${changed} rooms changed; ${left} still past their close time (should be 0).`,
    );
    if (left) process.exitCode = 3;
  } else {
    console.log("Dry run: nothing changed.");
  }
} catch (err) {
  const msg = String(err?.message ?? err).replace(/mongodb(\+srv)?:\/\/\S+/g, "<uri>");
  console.error(`FAILED: ${err?.name ?? "Error"}: ${msg}`);
  process.exitCode = 1;
} finally {
  await conn?.close();
}
