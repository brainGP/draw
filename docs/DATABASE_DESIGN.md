# 3. Database Design

Related: [Architecture](SYSTEM_ARCHITECTURE.md) · [Realtime](REALTIME_COLLABORATION_DESIGN.md) · [Security](SECURITY_PLAN.md)

## 3.1 Overview

- **MongoDB Atlas replica set.** Transactions are required for the project cap and for duplicate.
- **Mongoose 8** models live in `apps/web/models` and are re-exported for `apps/realtime` from `packages/shared/models` so both use one definition.
- **Auth.js** uses `@auth/mongodb-adapter` with the native client from `mongoose.connection.getClient()`, so there is a single connection pool.
- **Binary data** goes in GridFS (§3.4). Collections hold only metadata and the compressed Yjs state.
- Serverless connection reuse: the connection is cached on `globalThis` in `lib/db.ts`, with `maxPoolSize: 10` and `serverSelectionTimeoutMS: 5000`.

```mermaid
erDiagram
  USER ||--o{ ACCOUNT : has
  USER ||--o{ SESSION : has
  USER ||--o{ PROJECT : owns
  PROJECT ||--o{ MEMBERSHIP : has
  USER ||--o{ MEMBERSHIP : has
  PROJECT ||--o{ INVITE : has
  PROJECT ||--|| CANVASDOC : stores
  PROJECT ||--o{ SNAPSHOT : versions
  PROJECT ||--o{ GRIDFS_FILE : references
  USER ||--o{ PALETTE : has
  USER ||--o{ BRUSHPRESET : has
```

## 3.2 Collections & Mongoose schemas

### users / accounts / sessions (Auth.js managed)

`users`: `_id, name, email, image, emailVerified`, plus our fields: `projectCount: number` (denormalized, maintained transactionally), `settings: { pressureCurve, handedness, theme }`, `createdAt`.

- **`username`** (2026-12-13): the unique name others see when drawing together; lowercase, 3–20 characters (`lib/users/username.ts`). Missing until the person picks it right after their first sign-in. Index `{ username: 1 }`, unique, with `partialFilterExpression: { username: { $type: "string" } }` (named `username_unique`), so accounts without one never collide. The `users` model no longer builds indexes on connect (`autoIndex: false`); `npm run db:indexes` creates them.
- Rooms keep a copy of the name in `participants.name` / `requests.name`; a username change updates rooms that haven't ended.
- `sessions.createdAt` now also bounds a session's life: 90 days at most, however active (SECURITY_PLAN §7.14).
`sessions`: `sessionToken (unique), userId, expires`. The TTL index on `expires` cleans up expired sessions automatically.

### projects ✅ implemented (Phase 2), `apps/web/models/Project.ts`

```ts
{
  ownerId:      ObjectId (User, required),
  name:         String (1–120, trimmed, no control chars),
  description:  String (≤ 1000, default ""),
  canvasWidth:  Int 16–8192,   canvasHeight: Int 16–8192   // and ≤ 50 MP (validated in zod)
  backgroundColor:       "#rrggbb" (lowercase, default "#ffffff"),
  backgroundTransparent: Boolean (default false),
  thumbnailFileId: ObjectId | null           // GridFS 'thumbnails'; immutable, replaced on update
  collaborators: [{ userId, role: 'editor'|'viewer', addedBy, addedAt }]   // ≤ 50, embedded
  permissions: { linkAccess: 'none'|'viewer'|'editor' (default 'none'),     // Phase 7
                 collaboratorsCanDuplicate: Boolean (default true) },
  lastEditedBy: ObjectId | null,
  deletedAt:    Date | null,                 // soft delete ("Recently deleted")
  drawingStartedAt: Date | null,             // F8, Phase 3 M1: see "Drawing started" below
  createdAt, updatedAt                       // Mongoose timestamps
}
// One index per lobby sort; `_id` is the tiebreaker that makes cursors stable.
{ ownerId: 1, deletedAt: 1, updatedAt: -1, _id: -1 }
{ ownerId: 1, deletedAt: 1, createdAt: -1, _id: -1 }
{ ownerId: 1, deletedAt: 1, name: 1, _id: 1 }   collation { locale: 'en', strength: 2 }
{ 'collaborators.userId': 1, deletedAt: 1, updatedAt: -1 }   // "Shared with me" + access checks
```

**Timestamps.** `updatedAt` means _last modified_. It changes on rename and on any update, and records `lastEditedBy`. Uploading a thumbnail, deleting and restoring use `{ timestamps: false }`, so they don't count as edits. Opening a project doesn't write to the project at all (see `projectopens` below).

**Drawing started (`drawingStartedAt`, review finding F8, Phase 3 M1).**

- _Meaning, exactly:_ "at least one authorized device has saved artwork **locally** for this project". It does **not** mean the server has the artwork, that it's backed up, that it's synced, or that another device or collaborator can retrieve it. Phase 3 artwork exists only in the browser's IndexedDB ([Format §7](DRAWING_DOCUMENT_FORMAT.md#7-versioning-snapshots-and-recovery)).
- _Why:_ the drawing document copies the canvas size and background into its own `meta` when it is first created. Changing them later on the project alone would make the two disagree.
- _Set by_ `POST /api/projects/[id]/drawing-started` (owner or editor, not viewers). The client calls it after the first **confirmed** local save of a document containing at least one op. The request has no body; any body is rejected with 413, so artwork can't be sent through it.
- _Atomic and idempotent:_ `updateOne({_id, deletedAt: null, drawingStartedAt: null}, {$set: {drawingStartedAt: now}}, {timestamps: false})`. The first request wins; every later or concurrent request returns the stored timestamp. It doesn't change `updatedAt` or `lastEditedBy`.
- _Effect:_ while set, `PATCH /api/projects/[id]` rejects any change to `canvasWidth`, `canvasHeight`, `backgroundColor` or `backgroundTransparent` with **409 `CANVAS_LOCKED`** ("The canvas size and background can't be changed after drawing has started on this canvas."). The write itself filters on `drawingStartedAt: null`, so a resize can't land after a concurrent first save. Other edits (name, description) are unaffected.
- _Duplicate_ never copies it: no artwork is copied (Phase 6), so the copy starts with no drawing and editable canvas settings.
- _Older projects_ don't have the field; Mongo matches a missing field with `null`, so they behave as "not started". No migration is needed.
- _Retry:_ the client retries transient failures with backoff, and on every open re-sends when the local document has artwork but the project says it hasn't started. A failed notification is caught up later rather than lost.
- _Phase 6_ moves size and background into document operations; the flag then becomes the server-side "document exists" marker.

**The per-user limit (100 canvases)** is a counter on `users.projectCount`, checked with an atomic conditional update inside a transaction:

```js
users.updateOne(
  { _id: me, projectCount: { $lt: 100 } },
  { $inc: { projectCount: 1 } },
  { session },
);
// matched 0 → 409 PROJECT_LIMIT_REACHED; otherwise insert the project in the same transaction
```

- Concurrent creates all write the same user document, so MongoDB serializes them. Losers get a write conflict and are retried by `connection.transaction()`, or see the full counter and are refused.
- A plain `countDocuments` would **not** be safe here: two transactions could both count 99 and both insert. That's why a counter is used.
- Soft delete decrements the counter and restore re-reserves a slot, both inside a transaction.
- A double delete only decrements once, because the decrement depends on `modifiedCount === 1`.
- Tested: 120 parallel creates on an empty account produce exactly 100 projects and `projectCount = 100`.

**Design change from the original plan: embedded `collaborators` instead of a `memberships` collection.**

- _Reason:_ the brief asks for collaborators and permissions on the project. Collaborators are bounded (≤ 50). Embedding them means:
  - One read authorizes and renders a project (no `$lookup`).
  - Role changes are atomic with the project.
  - "Shared with me" uses a multikey index on `collaborators.userId`.
- _Trade-off:_ "my projects" is an `$or` of owner and collaborator. Each branch uses its own index.
- _When to revisit:_ if per-member data grows (for example a per-user last-opened time or notification settings), or collaborator counts approach the document limit. Moving to a `memberships` collection would then be a straightforward migration.

### projectopens ✅ implemented (pre-Phase 3 hardening), `apps/web/models/ProjectOpen.ts`

```ts
{ userId: ObjectId, projectId: ObjectId, openedAt: Date }
unique (userId, projectId)                 // upserted on open; one record per user and project
(userId, openedAt: -1, projectId: -1)      // "Recently opened" with a keyset cursor
(projectId)                                // cleanup on permanent delete
(openedAt) TTL 365 days                    // old activity expires on its own
```

- _Why:_ "Recently opened" is per-user state. It used to be a `lastOpenedAt` field on the shared project, so a collaborator opening a canvas reordered the owner's list, and every open wrote to the project (review finding F2).
- Records are written on create, on duplicate (for the person duplicating) and on `POST /api/projects/[id]/open`, which requires view access.
- The list joins back to `projects` with the normal access filter. Trashed, unshared and purged projects therefore never appear, and a record never grants access.
- A permanent delete removes the project's records. Records of projects a user lost access to are skipped when listing and expire through the TTL index.

### invites### invites

```ts
{ projectId, tokenHash: string /* sha256(token) */, role: 'editor'|'viewer',
  createdBy, expiresAt: Date, maxUses: number|null, uses: number, revokedAt: Date|null }
unique index tokenHash; TTL index on expiresAt (+7 days grace)
```

The raw token (32 random bytes, base64url) appears only in the link and is never stored.

### canvasdocs ✅ implemented 2026-12-13 for solo canvases, `apps/web/models/CanvasDoc.ts`

As built (simpler than the plan below; no realtime server):

```ts
{ _id: projectId,                // one per canvas: no index besides _id
  codec: 'zstd' | 'br',          // how `state` is compressed (lossless)
  state: Buffer,                 // zstd-3(Y.encodeStateAsUpdate(doc)): the whole artwork
  rawBytes: number,              // size before compression
  rev: number,                   // compare-and-swap counter, +1 per save
  updatedBy: ObjectId | null, updatedAt: Date }
```

- Saves (`POST /api/projects/[id]/updates` on a solo canvas) merge the update into `state` and replace it only if `rev` is unchanged (retry with jitter, up to 10 times; 503 after that, which the client retries). Two devices saving at once lose nothing.
- Reads (`POST /api/projects/[id]/sync`) unpack, diff against the client's state vector, and send only what it lacks.
- Limits: 4 MB per save as sent (gzipped), 32 MB unzipped, 64 MB unpacked canvas, 15 MB stored (one MongoDB document). Above that the save is refused with "too big to save online"; the device copy keeps working.
- Duplicating a canvas copies its server copy (and sets `drawingStartedAt`); deleting it forever deletes it. Room canvases keep their history in `canvasupdates`.

The original Phase 6 plan:

```ts
{ projectId: { unique },
  state: Buffer | null,          // zstd(Y.encodeStateAsUpdate(doc)), if ≤ 12 MB
  stateFileId: ObjectId | null,  // GridFS 'docstates' when larger
  encoding: 'yjs-v1+zstd',
  version: number,               // monotonically increasing per persist
  sizeBytes: number,             // uncompressed
  opCount: number,
  checkpoint: { layerTiles: [{ layerId, tx, ty, fileId }], upToClock: Buffer } | null,
  updatedAt }
```

### snapshots (version history / recovery)

```ts
{ projectId, createdBy, kind: 'auto'|'manual'|'pre-restore', label?: string,
  stateFileId: ObjectId /* GridFS 'docstates' */, thumbnailFileId, sizeBytes, createdAt }
index (projectId, createdAt -1)
```

Retention: the last 20 `auto` snapshots, all `manual` ones (at most 50 per project), and `pre-restore` ones for 30 days.

### palettes / brushpresets (per user)

```ts
Palette:     { userId, name, colors: [String /* #rrggbbaa */] (≤ 256), order }
BrushPreset: { userId, name, base: BrushKind, params: BrushParams /* zod-validated */, order }
```

## 3.3 Lobby queries ✅ implemented (`lib/projects/service.ts`)

```js
// scope: all | owned | shared | trash;  sort: updated | created | name | opened;  limit ≤ 100 (default 24)
filter = all    → { $or: [{ ownerId: me }, { 'collaborators.userId': me }], deletedAt: null }
         owned  → { ownerId: me, deletedAt: null }
         shared → { 'collaborators.userId': me, deletedAt: null }
         trash  → { ownerId: me, deletedAt: { $ne: null } }
search q        → { name: { $regex: escapeRegex(q), $options: 'i' } }   // literal, case-insensitive
cursor (signed token, see below) → { $or: [{ field: { $lt: v } }, { field: v, _id: { $lt: id } }] }
sort opened → walk projectopens(userId, openedAt desc) and join to projects with the filter above
sort            → { [field]: dir, _id: dir }   (+ collation for name)
```

- **Pagination:** keyset cursors, with one extra row fetched to detect `nextCursor`. Results are stable while data changes, with no skip cost.
- **Page tokens are signed** (`lib/projects/cursor.ts`): `base64url(JSON {s, v, id}).base64url(HMAC-SHA256)`, truncated to 16 bytes.
  - The key is derived with HKDF from `AUTH_SECRET`.
  - The signature also covers the user id, so a token works only for the user it was issued to, and only for its sort.
  - Malformed, altered, forged or mismatched tokens all get the same 400, "Invalid page token" (finding F3). Tokens don't expire, because access is re-checked on every query.
- **People:** owner and last-editor names and avatars are resolved with one batched `users` query per page.
- **NoSQL injection protection:**
  - Mongoose `sanitizeFilter` is on globally, so `$`-operators in user-supplied values become literal `$eq` matches.
  - Every server-built operator is explicitly wrapped in `trusted()`.
  - All inputs are zod-validated, and the strict schemas reject unknown keys such as `ownerId`.
  - Search text is regex-escaped.
  - Ids must be 24-hex strings.
- **Responses** never include another user's email address or the collaborators' identities; only counts and the user's own role.

## 3.4 GridFS buckets

| Bucket          | Contents                                          | Typical size                | Written by                                                                                                     |
| --------------- | ------------------------------------------------- | --------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `thumbnails` ✅ | ≤ 512 px WebP (PNG fallback) of the canvas        | 1–80 KB (≤ 256 KB enforced) | Phase 2: the workspace uploads one on first open (background only until Phase 3); later, debounced after edits |
| `patches`       | Fill/raster patch WebP (lossless) + bbox metadata | 5 KB–8 MB                   | Client upload before committing a `fill` op                                                                    |
| `checkpoints`   | Per-layer 256 px tile WebP (lossless)             | 1–60 KB each                | Compaction job                                                                                                 |
| `docstates`     | Large Yjs states and snapshots (zstd)             | up to 50 MB                 | Realtime / snapshots                                                                                           |
| `exports`       | _(Optional)_ server-side high-res exports         | –                           | Later; MVP exports client-side                                                                                 |

Every file's `metadata` holds `{ projectId, kind, createdBy, contentType, sha256 }`.

**Phase 2 status:** only `thumbnails` is used, through `PUT`/`GET /api/projects/[id]/thumbnail`. That route:

- accepts PNG or WebP only, checked by magic bytes, up to 256 KB;
- authorizes `edit` to write and `view` to read, and also checks that `metadata.projectId` matches the project;
- serves files with `nosniff` and `CSP: sandbox`.

Uploads are validated by signature but **not yet re-encoded** server-side; that's planned for Phase 9.

**Duplicating a project does not copy its thumbnail.** Artwork isn't copied until Phase 6, so the source thumbnail could show art the copy lacks. The copy shows its background preview until its first open renders a thumbnail.

**Concurrency and cleanup (finding F1):**

- An upload stores a new immutable file. It then swaps `thumbnailFileId` atomically with `findOneAndUpdate(..., { returnDocument: "before" })` and deletes exactly the file it replaced.
- If the swap matches nothing (the project was trashed or purged meanwhile) or fails, the upload deletes its own file and returns 404.
- After every upload, a sweep deletes the project's unreferenced files older than a 10-minute grace period (leftovers from crashes or failed deletes). The grace period protects uploads in flight.
- Permanent deletion uses `findOneAndDelete`, then deletes **all** of the project's files.
- Files are listed through a `thumbnails.files` index on `{metadata.projectId, uploadDate}`. It's created lazily by the storage layer, like the driver's own GridFS indexes.
- Request bodies are size-limited while streaming (finding F4), so oversized uploads never reach storage.

**Trash privacy (finding F7):** while a project is in the trash, only the owner can fetch its thumbnail. The generic `/api/files/[id]` route is planned for Phase 6.

Access always goes through `/api/files/[id]`, which loads `metadata.projectId` and checks membership before streaming. Responses carry `ETag: sha256`, `Cache-Control: private, max-age=31536000, immutable` (files are immutable and each new version gets a new id), and `X-Content-Type-Options: nosniff`.

Indexes: `fs.files` on `metadata.projectId` and on `metadata.kind`. These support garbage collection.

## 3.5 Binary encoding & compression

**Stroke samples** (packages/shared/encoding):

- Each sample has x, y (canvas px), pressure, tiltX, tiltY, twist and Δt.
- Quantization: x and y × 8 (⅛-px precision), pressure × 1023, tilt in whole degrees, Δt in ms.
- Delta-encoded per channel, then zig-zag + varint packed into a `Uint8Array`.
- A typical 200-sample stroke takes about 0.9 KB, versus about 14 KB as JSON. Decoding is lossless relative to the quantization.

**Yjs state (as built 2026-12-13, `apps/web/lib/sync/codec.ts`):**

- Stored as the Yjs V1 update compressed with **zstd level 3** (`node:zlib`; brotli q5 if a Node lacks zstd; the codec is stored per document). Lossless: the reopened document is the same state.
- Measured on canvases of 500 and 3,000 strokes (1.4 MB): zstd-3, brotli and gzip all reach ~65 % of the raw size, but zstd packs in 3.7 ms and unpacks in 1 ms, 4–8× and 2–4× faster than the others. Yjs's V2 format saved < 0.5 % more, so it isn't used. Stroke samples are already varint-packed, which is why the ratio is modest.

**HTTP (as built):**

- Saves over 8 KB are gzipped in the browser (`CompressionStream`) and marked `X-Body-Encoding: gzip`; the server unzips with a size cap (a gzip bomb gets 413).
- Sync replies over 2 KB are gzipped when the client sends `X-Accept-Body-Encoding: gzip` and are unzipped with `DecompressionStream`. `Content-Encoding` isn't used: Next.js drops that header from route handler responses.
- Large JSON responses are compressed by the platform (br/gzip).

**Images:**

- Thumbnails are lossy WebP q85 (≤ 512 px previews; the artwork itself is the lossless document above).
- Patches and checkpoints are lossless WebP, encoded in a worker with `OffscreenCanvas.convertToBlob`.

## 3.6 Persistence lifecycle

1. The realtime server keeps the Y.Doc in memory while a room is active.
2. `onStoreDocument` is debounced 2 s with a maximum wait of 10 s. It writes `state` (or `stateFileId`) to canvasdocs, with an optimistic check on `version`. It also updates `projects.updatedAt` and `lastEditedBy`.
3. When the last client leaves, the server does a final persist and unloads the doc after 30 s.
4. **Compaction** runs when `opCount > 3000` or `sizeBytes > 8 MB`, and only when the room is idle:
   - One trusted client renders, specifically the owner's browser on its next open, prompted silently. Server-side headless GL is deliberately avoided in the MVP.
   - That client uploads per-layer tile checkpoints. Ops older than the checkpoint clock are removed from the Y.Doc, and the doc is re-encoded fresh, which resets the Yjs tombstone history.
   - Undo history from before a compaction is lost; this is acceptable and documented in the UI.
5. Snapshots are taken every 15 minutes of active editing, on Ctrl+S (manual) and before a restore.

## 3.7 Limits

| Limit                                  | Value                        | Enforced in                                                                               |
| -------------------------------------- | ---------------------------- | ----------------------------------------------------------------------------------------- |
| Projects per user (owned, not deleted) | 100                          | ✅ Transaction: `users.projectCount < 100` guard with `$inc` (create, duplicate, restore) |
| Collaborators per project              | 50                           | ✅ Mongoose validator                                                                     |
| Canvas size                            | 16–8192 px per side, ≤ 50 MP | ✅ zod (client + server) + Mongoose                                                       |
| Layers                                 | 64                           | Realtime `beforeHandleMessage` validation + client                                        |
| Yjs state per project                  | 50 MB uncompressed           | Realtime (rejects updates over the limit; client shows "project full")                    |
| Single update message                  | 2 MB                         | Realtime                                                                                  |
| Patch upload                           | 8 MB                         | API                                                                                       |
| Total storage per user (soft)          | 2 GB                         | Nightly job flags; API refuses new patches over the limit                                 |

## 3.8 Backup, recovery & retention

- **Atlas continuous cloud backup** (point-in-time restore, 7-day window) plus daily snapshots kept for 30 days.
- A weekly `mongodump --gzip` copy is kept off-cluster (S3 Glacier or similar) as a separate failure domain. This is planned for Phase 10.
- **Project deletion ✅** is a soft delete (`deletedAt`), owner only. The lobby's "Recently deleted" view supports **Restore**, which needs a free slot, and **Delete forever**, which removes the document and its thumbnail file.
- **⏳ Not implemented yet:** the nightly job that hard-deletes trashed projects after 30 days. Until it exists (Phase 9), trashed projects stay until the owner deletes them forever. The UI doesn't promise automatic expiry.
- GridFS garbage collection: patches and checkpoints no longer referenced by the current doc or by any snapshot are deleted after 7 days.
- Client-side recovery: `y-indexeddb` keeps a local copy per project, and unsynced updates replay after a crash.

- **Room passcode (2026-12-14):** `rooms` gained three fields, with no new indexes and no migration (missing means off):
  - `passcode` (4 digits or null);
  - `passcodeTries` (`[{userId, fails}]`);
  - `requests.quiet` (asked while the passcode was on).
