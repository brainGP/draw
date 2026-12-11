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
`sessions`: `sessionToken (unique), userId, expires`. The TTL index on `expires` cleans up expired sessions automatically.

### projects
```ts
const ProjectSchema = new Schema({
  ownerId:   { type: ObjectId, ref: 'User', required: true, index: true },
  name:      { type: String, required: true, trim: true, maxlength: 120 },
  width:     { type: Number, min: 16, max: 8192, required: true },
  height:    { type: Number, min: 16, max: 8192, required: true },
  background:{ type: String, default: '#ffffff' },          // hex or 'transparent'
  thumbnailFileId: { type: ObjectId, default: null },        // GridFS 'thumbnails'
  thumbnailVersion:{ type: Number, default: 0 },
  memberCount: { type: Number, default: 1 },                 // >1 ⇒ "shared" badge
  lastEditedBy:{ type: ObjectId, ref: 'User' },
  deletedAt: { type: Date, default: null },
}, { timestamps: true });                                    // createdAt, updatedAt

ProjectSchema.index({ ownerId: 1, deletedAt: 1, updatedAt: -1 });
ProjectSchema.index({ ownerId: 1, deletedAt: 1, name: 1 }, { collation: { locale: 'en', strength: 2 } });
ProjectSchema.index({ ownerId: 1, deletedAt: 1, createdAt: -1 });
ProjectSchema.index({ deletedAt: 1 }, { partialFilterExpression: { deletedAt: { $type: 'date' } } });
```
Search: projects number at most about 100 per user plus shared ones, so a case-insensitive anchored regex over the user's own set is fine. A text index is unnecessary.

### memberships
```ts
{ projectId: ObjectId, userId: ObjectId, role: 'owner'|'editor'|'viewer',
  invitedBy: ObjectId, createdAt }
unique index (projectId, userId); index (userId, projectId)
```
The lobby query is "projects where membership.userId = me", joined to projects with `$lookup`, filtered on `deletedAt: null` and sorted.

### invites
```ts
{ projectId, tokenHash: string /* sha256(token) */, role: 'editor'|'viewer',
  createdBy, expiresAt: Date, maxUses: number|null, uses: number, revokedAt: Date|null }
unique index tokenHash; TTL index on expiresAt (+7 days grace)
```
The raw token (32 random bytes, base64url) appears only in the link and is never stored.

### canvasdocs (one per project)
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

## 3.3 Lobby queries
```js
// sort ∈ {updatedAt:-1, name:1, createdAt:-1}; q optional; page size 50
db.memberships.aggregate([
  { $match: { userId: me } },
  { $lookup: { from: 'projects', localField: 'projectId', foreignField: '_id', as: 'p' } },
  { $unwind: '$p' },
  { $match: { 'p.deletedAt': null, ...(q && { 'p.name': { $regex: '^'+escape(q), $options: 'i' } }) } },
  { $sort: sort }, { $limit: 50 },
  { $project: { role: 1, p: { name:1, updatedAt:1, createdAt:1, ownerId:1, thumbnailFileId:1, thumbnailVersion:1, memberCount:1 } } }
])
```
Owner names and avatars are resolved with a second batched query on `users`.

## 3.4 GridFS buckets
| Bucket | Contents | Typical size | Written by |
|---|---|---|---|
| `thumbnails` | 512 px WebP of the composite | 20–80 KB | Client upload (debounced, about 30 s after last edit) |
| `patches` | Fill/raster patch WebP (lossless) + bbox metadata | 5 KB–8 MB | Client upload before committing a `fill` op |
| `checkpoints` | Per-layer 256 px tile WebP (lossless) | 1–60 KB each | Compaction job |
| `docstates` | Large Yjs states and snapshots (zstd) | up to 50 MB | Realtime / snapshots |
| `exports` | *(Optional)* server-side high-res exports | – | Later; MVP exports client-side |

Every file's `metadata` holds `{ projectId, kind, createdBy, sha256 }`. Access always goes through `/api/files/[id]`, which loads `metadata.projectId` and checks membership before streaming. Responses carry `ETag: sha256`, `Cache-Control: private, max-age=31536000, immutable` (files are immutable and each new version gets a new id), and `X-Content-Type-Options: nosniff`.

Indexes: `fs.files` on `metadata.projectId` and on `metadata.kind`. These support garbage collection.

## 3.5 Binary encoding & compression

**Stroke samples** (packages/shared/encoding):
- Each sample has x, y (canvas px), pressure, tiltX, tiltY, twist and Δt.
- Quantization: x and y × 8 (⅛-px precision), pressure × 1023, tilt in whole degrees, Δt in ms.
- Delta-encoded per channel, then zig-zag + varint packed into a `Uint8Array`.
- A typical 200-sample stroke takes about 0.9 KB, versus about 14 KB as JSON. Decoding is lossless relative to the quantization.

**Yjs state:**
- The binary update format is already compact. On persist it is compressed with **zstd level 6** (`node:zlib` `zstdCompress`; on Node < 22.15 the fallback is brotli q5).
- Typical compression ratio on stroke-heavy docs is 2–3× on top of the varint packing.

**HTTP:**
- Large JSON responses are compressed by the platform (br/gzip).
- Client uploads over 64 KB use `CompressionStream('gzip')`.

**Images:**
- Thumbnails are lossy WebP q80.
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
| Limit | Value | Enforced in |
|---|---|---|
| Projects per user (owned, not deleted) | 100 | Transaction: `users.projectCount < 100` guard with `$inc` |
| Canvas size | 16–8192 px per side, ≤ 50 MP | zod + server |
| Layers | 64 | Realtime `beforeHandleMessage` validation + client |
| Yjs state per project | 50 MB uncompressed | Realtime (rejects updates over the limit; client shows "project full") |
| Single update message | 2 MB | Realtime |
| Patch upload | 8 MB | API |
| Total storage per user (soft) | 2 GB | Nightly job flags; API refuses new patches over the limit |

## 3.8 Backup, recovery & retention
- **Atlas continuous cloud backup** (point-in-time restore, 7-day window) plus daily snapshots kept for 30 days.
- A weekly `mongodump --gzip` copy is kept off-cluster (S3 Glacier or similar) as a separate failure domain. This is planned for Phase 10.
- Project deletion is a soft delete (`deletedAt`). A nightly job hard-deletes projects older than 30 days, along with their memberships, invites, canvasdoc, snapshots and GridFS files (by `metadata.projectId`). A "Recently deleted" view in the lobby allows restore within 30 days.
- GridFS garbage collection: patches and checkpoints no longer referenced by the current doc or by any snapshot are deleted after 7 days.
- Client-side recovery: `y-indexeddb` keeps a local copy per project, and unsynced updates replay after a crash.
