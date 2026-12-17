# F6: room history 2 MB audit (read-only)

Status: **NOT READY.** The implementation is defined below. The production numbers are not
measured yet, because this session has no production access and HANDOFF.md forbids connecting
to it. The owner runs `audit-room-history.mongosh.js` with a read-only database user.

Base: `b1903ae` with the uncommitted `f6-hostroom-benchmark`, `f6-hostroom-memory` and
`f6-budget-2mb` patches applied. No code was changed for this audit.

## Files inspected

- `HANDOFF.md`, `apps/web/AGENTS.md` (Next.js rules only; no Next.js code touched)
- `apps/web/lib/sync/canvas-store.ts`: `ROOM_HISTORY_BUDGET`, `roomHistorySize`,
  `assertHistoryWithinBudget`, `appendRoomUpdate`, `roomRewrite`, `readRoomCanvas`,
  `compactRoomCanvas`, `archiveRoomCanvas`, `seedRoomCanvases`, `prepareCanvasCopy`,
  `writeCanvasCopy`, `readSoloCanvas`, `MAX_STORED_BYTES`, `COMPACT_MAX_BYTES`
- `apps/web/lib/sync/service.ts`: `readCanvas`, `appendUpdate`
- `apps/web/lib/maintenance/run.ts`: monthly packing of closed room canvases
- `apps/web/lib/rooms/service.ts`: `seedRoomCanvases` call sites
- `apps/web/models/CanvasUpdate.ts`, `Project.ts`, `Room.ts`
- `docs/perf/F6_AUDIT.md`, `docs/perf/F6_IMPLEMENTATION.md`, `apps/web/load/f6-audit.load.ts`

## 1. What the 2 MB limit measures exactly

- **Quantity:** for one project, the sum over all of its `canvasupdates` rows of
  `$binarySize("$update")` (`roomHistorySize`, computed in MongoDB).
- **Compressed or not:** bytes as stored. Rows packed by `archiveRoomCanvas` (`codec` = zstd/br)
  count compressed. Ordinary and `compacted` rows count as raw Yjs.
- **Not counted:** `opIds`, `by`, `roomId`, `createdAt`, the BSON envelope, indexes, and the
  solo `CanvasDoc`. It is not the MongoDB document size.
- **Units:** 2,000,000 decimal bytes (not 2 MiB). The check counts the incoming update:
  `stored + update.byteLength > 2,000,000` returns 413 `CANVAS_HISTORY_TOO_LARGE`. Also refused:
  `rows + 1 > 10,000`.
- **Second limit:** the merged, uncompressed Yjs state above 3,000,000 bytes also returns 413.
  It is checked only after every row has been loaded and unpacked, so it is not free, and no
  database query can measure it.

## 2. Where it applies

- **Affected canvases:** room canvases only (`Project.roomId` set): shared rooms, impostor,
  relay and games. Room canvases stay editable after the room closes, so closed rooms count.
  Solo canvases are not affected (`CanvasDoc`, their own 15 MB limit).
- **Write paths:** every user change to a room canvas goes `appendUpdate` → `appendRoomUpdate`,
  which enforces the budget. `seedRoomCanvases` writes only the fixed initial state of a new
  room (exempt, harmless). Duplicates are written as solo canvases.
- **Opening an oversized canvas:** still works. `readRoomCanvas` has no budget: it loads,
  unpacks, merges and validates the whole history on every open.
- **Compaction and cleanup — new finding:** `roomRewrite` now skips when stored > 2 MB or
  merged > 3 MB (it used 24 MB / 32 MB before the 2 MB patch). It serves update-path
  compaction, read-time compaction and the monthly `archiveRoomCanvas` packing. So a canvas
  over 2 MB:
  1. never compacts again, so every open merges all of its rows;
  2. is never packed, even though packing could bring a raw-row canvas back under 2 MB;
  3. stays refused forever, with no automatic way back.

  The skip guards memory, but rewrites run once per canvas and not once per stroke for eight
  players at once. A separate, higher ceiling for rewrites (for example the old 24 MB, or
  `COMPACT_MAX_BYTES`) would restore compaction and packing for these canvases. Not changed
  here; it needs your go-ahead.

## 3. Production query

`audit-room-history.mongosh.js` (next to this report). It uses only `aggregate`,
`countDocuments` and `$lookup`, and prints aggregates only. It uses `secondaryPreferred`,
`maxTimeMS` of 15 minutes and `allowDiskUse`. That flag lets the server use temporary disk
for the group stage; it doesn't write data.

```js
// core of the measurement (same expression as roomHistorySize)
db.canvasupdates.aggregate([
  { $group: {
      _id: "$projectId",
      rows: { $sum: 1 },
      bytes: { $sum: { $cond: [{ $eq: [{ $type: "$update" }, "binData"] }, { $binarySize: "$update" }, 0] } },
      unmeasurableRows: { $sum: { $cond: [{ $eq: [{ $type: "$update" }, "binData"] }, 0, 1] } },
      packedRows: { $sum: { $cond: [{ $ifNull: ["$codec", false] }, 1, 0] } },
      lastRowAt: { $max: "$createdAt" } } },
  { $lookup: { from: "projects", localField: "_id", foreignField: "_id",
      pipeline: [{ $project: { _id: 0, roomId: 1, deletedAt: 1, roomClosedAt: 1, archivedAt: 1, updatedAt: 1 } }],
      as: "p" } },
], { allowDiskUse: true, maxTimeMS: 900000 })
```

It reports: room canvas total; at/below and above 2 MB (count, %); above 5 MB and 10 MB;
1.5–2 MB (next to hit the limit); rows above 10,000; max; p50/p90/p95/p99 (nearest rank,
empty canvases counted as 0); the six bands; and, for oversized canvases, whether the room is
still open, changed in the last 30 days, already archived, or has packed rows. It also lists
data-quality counts.

Run (owner only):

```sh
AUDIT_DB=<database name> mongosh "$MONGODB_URI_READONLY" --quiet --file audit-room-history.mongosh.js
```

## 4. Access needed

- A **read-only** MongoDB user (Atlas built-in role `read` on the app database), separate from
  the app's read-write credentials. Creating it is a MongoDB setting change, so it is the
  owner's decision (HANDOFF.md).
- `mongosh` on the machine that runs it. If it isn't installed, that's a package install and
  also the owner's call.
- Ideally an analytics or secondary node, off-peak. The group stage reads every row's binary
  data once.

## 5. Limitations

- The 3 MB merged limit can't be measured without unpacking production canvases locally,
  which would move drawing data off the server. The script only flags packed canvases over
  1 MB that are still under 2 MB as a risk group.
- "Active" means the room is still open (`roomClosedAt` null) or the canvas changed in the last
  30 days. Room documents expire (TTL), so live/lobby status of old rooms isn't available.
- It's a snapshot; sizes grow until a canvas compacts or packs.
- Rows whose `update` isn't binary are counted, not sized. Rows whose project is gone or
  deleted are reported separately and left out of the totals.

## 6. User impact if enabled

Each room canvas over 2 MB stops accepting strokes with 413 ("This canvas has too much history
to take more changes. Its saved artwork is unchanged."). The artwork stays readable and can be
duplicated. With the current code it stays that way, because compaction and packing also skip
it. Canvases between 1.5 and 2 MB will reach the limit during normal use.

## 7. Recommendation

- **Now: NOT READY.** No production numbers yet, and oversized canvases have no handling.
- **If the audit finds 0 canvases over 2 MB:** SAFE TO CONSIDER, after giving rewrites their own
  higher ceiling (section 2), so that future large canvases can still compact and pack.
- **If any are over 2 MB:** NEEDS MIGRATION / SNAPSHOTS. Opening them still loads full history,
  and they would be frozen. Options: give rewrites their own ceiling and let monthly packing
  shrink closed ones; exempt existing canvases for now; or do the snapshot work, which needs
  separate approval.

Rollout isn't approved or turned on by this audit.
