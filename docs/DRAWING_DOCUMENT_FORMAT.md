# Drawing Document Format

Related: [Engine](DRAWING_ENGINE_DESIGN.md) · [Database](DATABASE_DESIGN.md) · [Realtime](REALTIME_COLLABORATION_DESIGN.md) · [Phase 3 plan](PHASE_3_IMPLEMENTATION_PLAN.md)

> **Status: schema version 1 implemented in Phase 3 M1** (`packages/engine/src/doc`, `stroke/smp1.ts`, `brush/params.ts`): Yjs container, all op kinds validated, SMP1 codec, brush interning, blob refs and store, migrations runner, local persistence. M2 renders `fill` patches (decoded by the engine's own PNG decoder, premultiplied in the shader per §6); WebP-lossless blobs are validated but not decoded yet. Producers of `shape`, `text`, `fill` and `raster` ops come in later phases; their records are already validated. Schema version **1**. This document refines [Realtime §5.2](REALTIME_COLLABORATION_DESIGN.md#52-shared-document-schema-yjs). Where the two differ, this document takes precedence.

## 1. Goals and principles

1. **Editable, not flattened.** The artwork is an ordered list of immutable **operations** per layer. Pixels (tiles, checkpoints, thumbnails) are caches that can always be regenerated.
2. **Collaboration-ready from day one.** The format _is_ a CRDT document (Yjs), so moving from single-user (Phase 3) to multi-user (Phase 7) changes the transport, not the format.
3. **Compact.** Stroke samples are quantized, delta- and varint-encoded binary. Brush configs are interned. Large pixel data lives in content-addressed blobs outside the CRDT.
4. **Deterministic replay.** Every op contains everything needed to render it identically elsewhere: filtered samples, a brush hash, a seed, a color, and a clip mask. Ops never reference mutable state: no "current preset" and no "current selection".
5. **Versioned.** A document schema version plus a per-op version, forward-compatible reading and idempotent migrations.

## 2. Container: Yjs

```
Y.Doc (gc: true)
├─ meta: Y.Map
│    schemaVersion: 1
│    width: int, height: int                         // canvas px, 16–8192, ≤ 50 MP
│    background: { color: int /*0xRRGGBB*/, transparent: bool }
│    createdAt: epochMs
├─ layerOrder: Y.Array<string>                       // layer ids, bottom → top
├─ layers: Y.Map<layerId, Y.Map>
│    name: string (1–64)        visible: bool        opacity: number (0–1, step 1/255)
│    blend: 'normal'|'multiply'|'screen'|'overlay'|'darken'|'lighten'|'add'
│    locked: bool               alphaLocked: bool    deleted: bool (soft delete)
│    createdBy: userId          createdAt: epochMs
│    kind?: 'image'                                  // an imported picture (see §4.5)
│    ops: Y.Array<OpRecord>                          // canonical render order
│    base?: Y.Map<tileKey, blobHash>                 // compaction checkpoint (Phase 6+)
│    baseOps?: int                                   // number of ops folded into `base`
├─ brushes: Y.Map<brushHash, BrushParams>            // interned, immutable once written
└─ blobs: Y.Map<blobHash, BlobRef>                   // content-addressed pixel data (§5)
```

**Not in the document:** camera, active tool, selection-in-progress, brush-in-progress, colors in the picker and panel layout. These are per-user UI state, kept locally or in awareness (Phase 7).

**Why a `layerOrder` array plus a `layers` map?** Reordering moves a string in the array. Properties are independent last-writer-wins keys. A concurrent reorder and rename never conflict.

## 3. Brush interning

- `brushHash` = the first 16 bytes, in base64url, of `sha-256(canonicalJSON(BrushParams))`. Canonical JSON sorts keys and rounds floats to 4 decimals.
- When a stroke is committed, the brush is written to `brushes` in the same transaction if it's missing. Entries are never modified or deleted, except during compaction garbage collection.
- With 10,000 strokes made with 12 distinct brush settings, the document stores 12 configs (about 7 KB) instead of about 6 MB of repeated JSON.
- `BrushParams` is defined in [Engine §4.4](DRAWING_ENGINE_DESIGN.md#44-brush-model). It has its own `v` field so it can evolve independently.

## 4. Operation records

### 4.1 Common fields

```ts
interface OpBase {
  v: 1; // op schema version
  id: string; // 96-bit random, base64url (16 chars); unique across clients
  k: OpKind; // 'stroke' | 'shape' | 'text' | 'fill' | 'raster'
  by: string; // author user id (server-checked to equal the session user, Phase 7)
  t: number; // epoch ms at commit (informational; never used for ordering)
  bbox: [x: int, y: int, w: int, h: int]; // canvas px, conservative; drives the per-tile index
  clip?: BlobHash; // selection mask (R8 PNG) the op was confined to
}
```

Ops are plain objects (Yjs `ContentAny`). `Uint8Array` fields are stored as binary. **Ops are immutable**: to edit, delete the old op and insert a new one in the same transaction (for example, re-editing text).

### 4.2 Stroke samples: binary codec `SMP1`

```
byte 0      format = 1
byte 1      channels bitmask: 0x01 pressure · 0x02 tilt · 0x04 twist · 0x08 time
varint      n  (1 … 65 535 samples; longer strokes are split into continuation ops in the same transaction)
zz-varint   x0, y0                       (units of 1/8 canvas px)
then, struct-of-arrays, each channel's (n−1) deltas as zig-zag varints:
  dx[], dy[]                             1/8 px
  pressure:  p0 (u16, 0–1023) then dp[]  (if 0x01)
  tilt:      tx0, ty0 (int8 degrees, −90…90) then dtx[], dty[]   (if 0x02)
  twist:     tw0 (u16 degrees 0–359) then dtw[] (wrapped to −180…179)  (if 0x04)
  time:      dt[] unsigned varint ms, clamped to 65 535            (if 0x08)
```

- Mouse and touch strokes omit pressure, tilt and twist. Time is included only for time-dependent brushes (airbrush).
- These are the **filtered** samples ([Engine R2-1](DRAWING_ENGINE_DESIGN.md#40-what-changed-in-revision-2-and-why)).
- Quantization is lossless relative to what's rendered: 1/8 px is below visible precision, and 10-bit pressure exceeds most drivers' effective resolution.

| Stroke (200 samples)             | Encoded size | Same data as JSON |
| -------------------------------- | ------------ | ----------------- |
| Mouse, no time                   | ≈ 0.5 KB     | ≈ 6 KB            |
| Pen with pressure                | ≈ 0.9 KB     | ≈ 10 KB           |
| Pen with pressure, tilt and time | ≈ 1.4 KB     | ≈ 16 KB           |

The sizes are estimates from typical deltas: 120 Hz input with 2–10 px per sample gives 1–2 bytes per coordinate.

**Measured in M1** (`packages/engine/test/smp1.test.ts`, deterministic _synthetic_ 120 Hz traces with 2–10 px steps, 200 samples): mouse **437 B** (JSON 9.4 KB), pen with pressure **631 B** (15.5 KB), pen with pressure, tilt and time **1,230 B** (24.5 KB). All are within the estimates above, and the tests fail if a codec change exceeds them. Recorded real-device traces replace the synthetic ones once input capture lands (M3).

### 4.3 Record kinds

```ts
interface StrokeOp extends OpBase { k: 'stroke';
  brush: BrushHash; color: number /*0xRRGGBB*/; seed: number /*u32*/;
  samples: Uint8Array /*SMP1*/; cont?: string /*previous op id when split*/ }

interface ShapeOp extends OpBase { k: 'shape';
  shape: 'rect' | 'ellipse' | 'line' | 'polygon' | 'polyline';
  pts: Int32Array-like number[];            // 1/8 px, local space
  m: [a, b, c, d, e, f];                    // local → canvas affine
  stroke?: { width: number; color: number; join: 'miter'|'round'|'bevel'; cap: 'butt'|'round'|'square' };
  fill?: { color: number };
  opacity: number; aa: boolean }

interface TextOp extends OpBase { k: 'text';
  text: string /*≤ 5 000 chars*/; font: { family: BundledFontId; weight: number; italic: boolean; size: number };
  color: number; align: 'left'|'center'|'right'; lineHeight: number; width?: number; m: [a,b,c,d,e,f];
  raster: BlobHash }                        // authoring client's rasterization: the rendered truth

interface FillOp extends OpBase { k: 'fill';
  patch: BlobHash; at: [x: int, y: int];    // RGBA patch placed at integer offset
  params: { tolerance: number; contiguous: boolean; sampleAll: boolean; gap: number; aa: boolean; color: number } }  // informational

interface RasterOp extends OpBase { k: 'raster';   // move, transform, paste, clear
  erase?: { mask: BlobHash; at: [int, int] } | { rect: [int, int, int, int] };
  place?: { patch: BlobHash; at: [int, int]; m?: [a,b,c,d,e,f] } }   // m: picture px → canvas px
```

**Determinism policy by kind:**

| Kind     | Rendered from                                                                      | Why                                                                                                |
| -------- | ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `stroke` | Samples + brush + seed, replayed through the dab shader                            | Compact, and re-renderable at any export scale                                                     |
| `shape`  | Geometry, through the SDF shape shader                                             | Compact, resolution-independent, SVG-exportable                                                    |
| `text`   | **The `raster` blob**; text parameters are kept only for re-editing and SVG export | Browsers rasterize text differently (hinting, shaping), so a blob guarantees identical pixels      |
| `fill`   | The `patch` blob                                                                   | A flood fill depends on the pixels the author saw and can't be replayed safely on a changed canvas |
| `raster` | `place`: the patch through `m`, resampled on the **CPU** (§4.5); `erase`: pending  | CPU resampling in plain double arithmetic gives the same bytes on every browser and GPU            |

**Placed patches (as built 2026-12-13).** A `raster` op with `place` draws its patch's pixel (u, v) at picture point (at.x + u, at.y + v), carried onto the canvas by `m` (identity when absent). Without `m`, or with a whole-pixel move, it is drawn exactly like a `fill` patch. Otherwise it is resampled on the CPU for each tile (`render/placed.ts`, used by the renderer and the reference alike):

- each canvas pixel belongs to the one piece whose rectangle its centre maps into, so the pieces of one picture tile the canvas with no gaps, overlaps or seams;
- colour is bilinear in premultiplied alpha, clamped to the piece's own pixels;
- shrunk pictures average up to 3 × 3 samples per pixel.

Moving, scaling, turning or flipping things with the select tool never re-encodes pixels:

- a stroke gets new samples carried through the transform, with its brush size multiplied by √|det| (a new interned brush), so it stays sharp;
- a lasso shape composes its own `m`;
- a fill or a placed patch becomes a `raster` `place` of the same blob with the combined `m`.

The new ops replace the old ones at the same index (`DocTx.replaceOp`), so the order on the layer is kept, and the whole change is one undo step.

### 4.4 Layer operations

Layer changes aren't op records. They are transactions on `layerOrder` and the layer `Y.Map`s:

- **Add:** insert an id into `layerOrder` and set `layers[id]`.
- **Delete:** set `deleted: true` (soft), so undo and concurrent edits can restore it.
- **Reorder:** delete and insert in one transaction, with the deterministic duplicate cleanup from [Realtime §5.5](REALTIME_COLLABORATION_DESIGN.md#55-ordering--conflict-handling).
- **Duplicate:** a new layer whose `ops` copies the records with fresh `id`s. Blobs are shared by hash, so no pixels are copied.
- **Image layers** (`kind: 'image'`): an imported picture. Its ops are `raster` `place` pieces of one picture (≤ 16 KiB each, so they travel inline) sharing one `m`, with a transparent one-pixel ring around the picture so its edges stay smooth when turned. Clients don't draw, erase or fill on an image layer; the select tool moves, scales, turns and flips the whole picture. `kind` is optional: layers without it are ordinary drawing layers.
- **Merge down:** the client renders the upper layer, with its opacity and blend mode applied, into a `raster` op on the lower layer. Then it soft-deletes the upper layer, all in one transaction. Copying the upper layer's ops instead would be wrong: they would lose the upper layer's opacity and blend mode. A merge never alters existing ops.

## 5. Blobs (content-addressed pixel data)

```ts
interface BlobRef {
  mime: "image/png" | "image/webp"; // PNG or lossless WebP; lossy WebP only for imported pictures
  w: number;
  h: number;
  bytes: number;
  kind: "patch" | "mask" | "text" | "tile";
  inline?: Uint8Array; // present when bytes ≤ 16 KiB
}
```

- `BlobHash` = sha-256 of the **encoded bytes**, as 64 hex chars. Identical content uploads once.
- **Imported pictures** are cut into pieces encoded as lossy WebP (quality 0.85, 0.75 if needed), because photos as PNG wouldn't fit the server's limit for one change (rooms: 1 MB). The pieces of one picture add up to at most 800 kB; bigger pictures are shrunk until they fit (long side at most 2048 px). Browsers that can't encode WebP (Safari) use PNG at a lower resolution. WebP is decoded by the browser (`createImageBitmap`, no premultiplying or colour conversion); PNG keeps the engine's own decoder.
- **Lifecycle:**
  1. The authoring client encodes and hashes the blob in a raster worker and stores it in **IndexedDB** (`dt-blobs`).
  2. It commits the op immediately. The UI never waits on the network.
  3. It uploads in the background (Phase 6+) to `PUT /api/projects/[id]/blobs/[hash]`. The server checks the hash, sniffs the type, checks dimensions and size (≤ 8 MiB), and stores the blob in the GridFS `patches` bucket with `metadata.sha256` and `metadata.projectId`.
- Peers fetch missing blobs from `GET /api/projects/[id]/blobs/[hash]`, which is access-checked and immutable-cached. Until a blob arrives, the affected tiles show a subtle "loading" hatch and keep retrying.
- **Garbage collection** (Phase 6+): a blob is deletable when no live op, `base` tile or version snapshot references it. GC runs only server-side, after compaction.

## 6. Coordinate and color conventions

- Canvas origin is at the top-left. +x points right, +y down. Units are canvas px; document coordinates are integers (1/8 px in samples and shape points; whole px in `bbox` and `at`).
- Colors are sRGB `0xRRGGBB` integers. Alpha comes from brush opacity and flow, op `opacity`, or blob pixels. Blob pixels are **straight (non-premultiplied)** RGBA in PNG; the renderer premultiplies on upload.
- `tileKey` = `"tx:ty"`, with tiles 256 px on a side.

## 7. Versioning, snapshots and recovery

**Schema evolution:**

- `meta.schemaVersion` is the document version, and `v` on each op and on `BrushParams` is the record version.
- Readers render every _known_ `(k, v)` and **preserve unknown ones untouched**. Unknown ops are drawn as nothing, a "newer content" badge appears, and editing stays enabled.
- If `schemaVersion` is greater than the client supports, the document opens **read-only** with an "Update the app" banner.
- Migrations are pure functions `vN → vN+1`. They run in one transaction with origin `migration`, which `UndoManager` doesn't track. They're idempotent (guarded by `schemaVersion`) and are executed by the first editor client to open the document; from Phase 6, the server runs them.

**Local save and crash recovery (Phase 3):**

- The document persists locally with `y-indexeddb` in database `dt-doc:<projectId>`, and blobs in `dt-blobs`. Every committed op is durable locally within one IndexedDB transaction, about 1–5 ms after pointerup.
- **Worst-case loss on a crash: the stroke in progress.**
- Local data is per browser profile. **On sign-out or sign-out-everywhere, the client deletes the `dt-doc:*` and `dt-blobs` databases**, so private artwork doesn't linger on shared computers.

**Server save (as built 2026-12-13, without a realtime server):** solo canvases are saved through `POST /api/projects/[id]/updates` (debounced 2 s, at most 10 s apart; on tab hide and page close too) and merged on the server into one document in `canvasdocs`, compressed with zstd-3 (lossless). Opening pulls what the device lacks; a canvas already on the device opens at once and syncs in the background, a new device waits for the server copy. Canvases drawn before this upload their whole local copy on their next open. Details: [DATABASE_DESIGN §3.2 canvasdocs](DATABASE_DESIGN.md) and §3.5.

**Server save (Phase 6 plan):**

- The realtime server (single-user mode first) persists `Y.encodeStateAsUpdate(doc)`, zstd-compressed, to `canvasdocs`. States over 12 MB spill to GridFS `docstates`.
- Saves are debounced 2 s, with at most 10 s between them.
- The save indicator states are **Saved on this device** (Phase 3, local only) → from Phase 6: **Saving… → Saved → Offline (n changes pending) → Error**.

**Versions (Phase 6):**

- Full encoded states are stored every 15 minutes of activity and for named versions ("Version 3: inks done").
- Yjs `Y.snapshot` isn't used, because it requires `gc: false`, which makes documents grow without bound.
- **Restore** builds a document from the version and replaces live `meta`, `layerOrder` and `layers` in one transaction with origin `restore`. That is a _new_ state: everyone sees it, and history isn't rewritten.

**Drawing history (timelapse and audit):** op order plus `by` and `t` already give a replayable history of the canvas. A timelapse can be produced by replaying ops in order (later phase).

**Compaction (Phase 6+, behind a flag):**

- When a layer has more than 2,000 ops, or its replay exceeds 500 ms on the reference device, an editor client renders a prefix of ops older than 24 h into `base` tiles (`kind: 'tile'` blobs), sets `baseOps`, and removes those ops. This happens in one `compaction` transaction.
- Compaction is **client-authored**, because the server has no GPU. The server validates structure and sizes only; editors can already write arbitrary pixels, so this grants no new power.

## 8. Relation to the `projects` collection

| Field                                         | Phase 3–5 source of truth                                                       | Phase 6+ source of truth                                                                                                   |
| --------------------------------------------- | ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `width`, `height`, `background`               | Mongo `projects`, copied into `meta` when the document is first created locally | **Doc `meta`.** The server mirrors it into `projects.canvasWidth/Height/backgroundColor/backgroundTransparent` on persist. |
| Name, description, collaborators, permissions | Mongo `projects`                                                                | Mongo `projects` (never in the doc)                                                                                        |
| `lastEditedBy`, `updatedAt`                   | Mongo (from the API)                                                            | Updated by the realtime server on persist                                                                                  |

**Consequence:** from Phase 6, `PATCH /api/projects/[id]` must stop changing the canvas size and background directly. They become document operations, so they are undoable and synchronized. Resizing the canvas is a `meta` change and never rewrites ops: content outside the bounds is clipped at render, not destroyed.

## 9. Limits and validation

| Item                  | Limit                                              | Enforced                    |
| --------------------- | -------------------------------------------------- | --------------------------- |
| Layers                | 64 (memory tiers may warn earlier)                 | Client; server from Phase 7 |
| Samples per stroke op | 65,535 (auto-split)                                | Codec                       |
| Text length           | 5,000 chars                                        | zod                         |
| Shape points          | 10,000                                             | zod                         |
| Blob size             | 8 MiB encoded; ≤ canvas size in px                 | Client and server           |
| Inline blob           | ≤ 16 KiB                                           | Codec                       |
| Interned brushes      | 1,000 per document                                 | Client; server (Phase 7)    |
| Document size         | 50 MB encoded (warn at 35 MB → suggest compaction) | Server (Phase 6)            |
| Single update         | 2 MB                                               | Server (Phase 7)            |

Every op, brush and blob ref has a **schema in `packages/engine/src/doc/schema.ts`**. _Implementation note (M1):_ these are small dependency-free validators (`doc/validate.ts`), not zod. The plan's decision D2 limits the engine's runtime dependencies to `yjs` and `y-indexeddb`, and that takes precedence over the wording "zod" here. The rules, limits and error paths are the same. The web app keeps using zod for its API. The schema is applied:

- on local commit, as a development assertion;
- to every remote update, through a shadow-doc decode, in Phase 7;
- on load, where invalid records are quarantined: kept, skipped in rendering, and reported.

## 10. Example (one stroke, conceptual)

```jsonc
// layers["L1"].ops[42]  (binary fields shown as byte counts)
{
  "v": 1,
  "id": "q3Zx9w0K1fYbB2aR",
  "k": "stroke",
  "by": "665f…",
  "t": 1797000000000,
  "bbox": [120, 340, 410, 96],
  "brush": "Jm2u0yQ0aW1n1Xz9n1H2Ng",
  "color": 1450172,
  "seed": 2903314821,
  "samples": "<Uint8Array 912 B, SMP1, channels=pressure>",
}
```
