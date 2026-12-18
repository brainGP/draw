# 4. Drawing Engine Design

Related: [Document format](DRAWING_DOCUMENT_FORMAT.md) · [Rendering performance](RENDERING_PERFORMANCE.md) · [Workspace UX](DRAWING_WORKSPACE_UX.md) · [Phase 3 plan](PHASE_3_IMPLEMENTATION_PLAN.md) · [Realtime](REALTIME_COLLABORATION_DESIGN.md) · [ADR-002](TECHNICAL_DECISIONS.md#adr-002-rendering-custom-webgl2)

> **Revision 2 (Phase 3 preparation, 2026-12-12).** This revision builds on the original planning design and changes 10 decisions after review. Each change is marked **[R2]**, and §4.0 explains why. **Status: partly implemented.** M0: capabilities and shader pipeline. M1: core and document (§4.9). M2: renderer core (§4.6, §4.7, §4.11; see [perf/M2_RESULTS.md](perf/M2_RESULTS.md)). M3: input router, pressure classification, smoothing and lazy stabilizer, dab generator, stroke buffer, commit/merge and replay (§4.2–§4.6; see [perf/M3_RESULTS.md](perf/M3_RESULTS.md)). Presets, eraser, texture tips, grain, other tools, history tiers, hosts and export are not implemented yet. *(Update 2026-12-14: presets, eraser and a procedural paper grain (`textureId: "paper"`, `brush/grain.ts`, computed in `dab.frag` and the CPU reference) have since shipped; texture tips and image-based grains have not.)*

The engine is a custom WebGL2 painting engine in `packages/engine`. It is framework-free TypeScript plus GLSL ES 3.00. Its **only runtime dependencies are `yjs` and `y-indexeddb`** (and their own dependency `lib0`), and they're used only by the `doc/` module. Rendering, input and tools have none. Their only link to the document is the `DocStore` interface (§4.9), which the Yjs implementation provides. React is never on the drawing path.

## 4.0 What changed in revision 2 and why

| #     | Original plan                                                                     | Problem found in review                                                                                                                                  | Revision 2                                                                                                                                                   |
| ----- | --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| R2-1  | Commit the raw pointer samples, then re-run smoothing and stabilization on replay | The stabilizer radius is in _screen_ px, so the result depends on the zoom at drawing time. Replays on another client, or at another zoom, would differ. | Commit the **filtered** samples (the path the user saw). Only the dab generation is replayed. (§4.3)                                                         |
| R2-2  | The stroke buffer is one texture sized to the stroke's bounding box, and it grows | A long stroke on an 8192² canvas needs an 8192² texture: 256 MiB, and more than `MAX_TEXTURE_SIZE` on many tablets                                       | The stroke buffer is **sparse 256² tiles**, just like layers (§4.6)                                                                                          |
| R2-3  | RGBA8 everywhere                                                                  | Low-flow brushes (airbrush flow 0.05) band visibly in 8-bit accumulation                                                                                 | The stroke buffer is **RGBA16F** when half-float render targets exist, else RGBA8 plus ordered dithering. Layers stay RGBA8. (§4.6)                          |
| R2-4  | Each op embeds a full `BrushParams` snapshot                                      | About 600 B of repeated JSON per stroke, more than the samples themselves                                                                                | Brush configs are **content-addressed and interned** (`brushes` map, referenced by hash) (doc §3)                                                            |
| R2-5  | Fill/raster patches are uploaded to GridFS _before_ the op is committed           | Breaks offline and local-only use (Phases 3–5 have no server persistence) and blocks the UI on the network                                               | Patches are **content-addressed blobs** (sha-256). The op is committed at once; the blob is stored locally and uploaded later (doc §5)                       |
| R2-6  | Rendering always runs on the main thread                                          | React, layout and GC on the main thread cause dropped frames while drawing                                                                               | A **`RenderHost` interface**: the same renderer runs in a worker (OffscreenCanvas) when supported, else on the main thread (§4.1)                            |
| R2-7  | Undo rebuilds tiles from a checkpoint plus every op touching them                 | Undo cost grows with layer history                                                                                                                       | Adds **tile pre-images** for an O(1) undo of your latest op, plus **tile keyframes** to bound rebuilds (§4.10)                                               |
| R2-8  | Selection is local-only, and strokes inside a selection aren't described          | A stroke clipped by a selection would replay **unclipped** on other clients                                                                              | The selection mask is a blob referenced by `clip` in the op (doc §4)                                                                                         |
| R2-9  | Export composites on Canvas2D                                                     | Canvas2D blending differs from the WebGL compositor, so exports wouldn't match the screen                                                                | Export uses the **same WebGL renderer** on an OffscreenCanvas (§4.12)                                                                                        |
| R2-10 | A fixed 512 MB / 192 MB GPU budget                                                | 64 layers × 8192² cannot fit on any tablet                                                                                                               | **Device tiers** with tile budgets, LRU eviction, and per-tier layer and canvas warnings ([Perf §8.4](RENDERING_PERFORMANCE.md#84-memory-model-and-budgets)) |

## 4.1 Architecture

```mermaid
flowchart LR
  subgraph Main["Main thread"]
    DOM[Canvas element<br/>pointer/wheel/key events] --> IN[InputRouter<br/>capability detection,<br/>palm rejection, gestures]
    IN --> TOOLS[Tool controller]
    TOOLS --> SP[Stroke pipeline<br/>smoothing · stabilizer · resampler]
    SP -->|filtered samples| LIVE[Live stroke]
    LIVE -->|pointerup: one transaction| DOC[(DocStore<br/>Y.Doc)]
    DOC -->|observe: op added/removed| SCHED[Render scheduler]
    UI[React workspace UI] <-->|subscribe / commands| API[Engine API]
    API --> TOOLS
  end
  subgraph R["Render thread (worker if supported, else main)"]
    DAB[Dab generator<br/>pressure LUT, tilt, seeded jitter]
    SB[Stroke buffer<br/>sparse tiles, RGBA16F]
    TC[Layer tile cache<br/>GPU atlas pages + LRU]
    COMP[Compositor<br/>below-cache · active · above-cache]
    OV[Overlays<br/>cursor, selection, grid, handles]
    DAB --> SB --> COMP
    TC --> COMP --> OV --> SCREEN[OffscreenCanvas / canvas]
  end
  LIVE -->|samples, transferable| DAB
  SCHED -->|replay/invalidate commands| TC
  subgraph W["Raster workers (pool of 1–2)"]
    FF[Flood fill] ; ENC[PNG/WebP encode · sha-256] ; DEC[Decode blobs]
  end
  TOOLS <--> FF
  TC <--> ENC
```

**Threads:**

- **Main:** DOM input (pointer events are only delivered here), the React UI, the `Y.Doc`, tool state machines and the stroke pipeline. The stroke pipeline runs here because it needs `getCoalescedEvents()` from the event itself.
- **Render:** everything touching WebGL, inside a `RenderHost`.
  - `WorkerRenderHost` uses `canvas.transferControlToOffscreen()` and a dedicated module worker. It is picked only when the worker itself reports that `OffscreenCanvas.getContext('webgl2')` succeeds. Detection must happen _inside the worker_, because Safari 16.4 shipped a 2D-only OffscreenCanvas, and Safari 17 on older macOS reportedly lacked WebGL in workers.
  - `MainThreadRenderHost` runs the identical renderer code in-process. It's the fallback and the default for the first Phase 3 milestones.
- **Raster workers:** CPU-heavy work that must not block either thread: flood fill, encoding and hashing, blob decoding, thumbnail and export encoding.

**Messages:** commands are small typed records. Sample batches and pixel buffers are sent as **transferable `ArrayBuffer`s**. **`SharedArrayBuffer` is not used**: it needs cross-origin isolation (COOP and COEP `require-corp`), which would break third-party images such as Google avatars and complicate embedding. The added `postMessage` latency (≈0.1–0.5 ms) is within budget ([Perf §8.1](RENDERING_PERFORMANCE.md#81-targets)).

**Modules (`packages/engine/src`):**

| Module     | Responsibility                                                                                                                                                                                                  |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `core/`    | Math (vec2, mat3), seeded PRNG (`mulberry32`), Bézier pressure LUT, id generation, sha-256 helper (WebCrypto)                                                                                                   |
| `caps/`    | Capability detection: input (pressure, tilt, twist, coalesced, predicted, hover) and GPU (`MAX_TEXTURE_SIZE`, float render targets, timer queries, worker WebGL). The result is a `Capabilities` record (§4.2). |
| `input/`   | `InputRouter`: pointer capture, coalesced/predicted extraction, pointer-type routing, palm rejection, gesture recognizer                                                                                        |
| `stroke/`  | One-euro smoothing, lazy and window stabilizers, Catmull-Rom plus arc-length resampler, sample encoder/decoder                                                                                                  |
| `brush/`   | `BrushParams` schema and defaults, presets, hashing and interning, dab generator (pure function)                                                                                                                |
| `doc/`     | `DocStore` interface, Yjs implementation, op codecs, zod validation, migrations, blob store                                                                                                                     |
| `render/`  | GL context and state cache, shader programs, atlas pages, tile cache, stroke buffer, compositor, overlays, readback, context-loss recovery                                                                      |
| `history/` | Undo/redo integration (UndoManager), tile pre-images, keyframes, per-tile op index                                                                                                                              |
| `tools/`   | The `Tool` interface and each tool (§4.8)                                                                                                                                                                       |
| `camera/`  | View transform, zoom/pan/rotate/flip, fit, screen ↔ canvas mapping, HiDPI sizing                                                                                                                                |
| `raster/`  | CPU raster algorithms: flood fill, mask ops, dilation, premultiply, encode/decode wrappers                                                                                                                      |
| `host/`    | `RenderHost` interface, worker and main-thread hosts, message protocol                                                                                                                                          |
| `api/`     | Public `Engine` facade used by the React workspace: commands plus a small observable store                                                                                                                      |

The React workspace (`apps/web/components/workspace/`) consumes `Engine` through `useSyncExternalStore`. **No state library is added.** The engine exposes `subscribe/getSnapshot` for its UI state (active tool, brush, colors, zoom, layers view model, save status).

## 4.2 Capability detection (never assume stylus or GPU features)

The engine reads capabilities at startup, and **updates them from observed input** because many facts are only knowable once a pen touches the screen.

```ts
interface Capabilities {
  // GPU (from the render host)
  webgl2: boolean;
  maxTextureSize: number;
  maxArrayTextureLayers: number;
  halfFloatTarget: boolean; // EXT_color_buffer_half_float or EXT_color_buffer_float renderable RGBA16F
  floatBlend32: boolean; // EXT_float_blend (not on iOS; not required)
  timerQuery: boolean; // EXT_disjoint_timer_query_webgl2 (perf harness only)
  workerWebGL: boolean; // reported by the worker itself
  desynchronized: boolean; // context attribute honoured (Chromium)
  // Input (static API presence)
  coalescedEvents: boolean; // 'getCoalescedEvents' in PointerEvent.prototype
  predictedEvents: boolean; // 'getPredictedEvents' in PointerEvent.prototype
  pointerRawUpdate: boolean; // 'onpointerrawupdate' in window (Chromium)
  // Input (observed at runtime, per pointerType)
  pen: {
    seen: boolean;
    pressure: "unknown" | "real" | "binary";
    tilt: "unknown" | "real" | "none";
    twist: boolean;
    hover: boolean;
    altitudeAzimuth: boolean;
  };
}
```

| Capability                                                          | Expectation (verify on devices, see §4.13)                                                                                                                                                      | When missing                                                                                 |
| ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Pointer Events with `pressure`                                      | All target browsers expose the field. _Real_ values depend on OS and driver: Windows needs Windows Ink in Firefox and Chromium; Linux pen support is inconsistent and often arrives as a mouse. | Pressure is classified as `binary` (0/0.5/1 only) → constant pressure plus a one-time notice |
| `tiltX/tiltY`, `altitudeAngle/azimuthAngle`                         | Wacom, Surface and Apple Pencil usually report them. Angle properties are newer.                                                                                                                | Derive angles from tilt, or use none: tilt dynamics turn off                                 |
| `twist`                                                             | Rare (some Wacom art pens)                                                                                                                                                                      | Rotation-from-twist is hidden                                                                |
| `getCoalescedEvents()`                                              | Chromium and Firefox. Safari since iOS/macOS 18.2 (with a reported `pointerId` bug in 18.2 coalesced events, so trust the parent event's id).                                                   | Use the parent event only: fewer samples, still correct                                      |
| `getPredictedEvents()`                                              | Chromium; newer Safari                                                                                                                                                                          | No prediction tail                                                                           |
| Pen hover (`pointermove` with `buttons===0`, `pointerType==='pen'`) | iPad Pencil hover, Wacom                                                                                                                                                                        | The cursor preview shows only while drawing                                                  |
| Worker WebGL2                                                       | Chromium, Firefox, Safari 17+ (OS-dependent)                                                                                                                                                    | Main-thread host                                                                             |
| Half-float color targets                                            | Most desktop GPUs; iOS reports support, but verify                                                                                                                                              | RGBA8 stroke buffer plus dithering                                                           |
| `desynchronized`                                                    | Chromium                                                                                                                                                                                        | Normal compositing (about +1 frame latency)                                                  |

**Pressure classification** (per pen device and session):

1. On each pen stroke, observe distinct pressure values with bounded storage throughout the stroke. The first non-binary reading releases the startup hold immediately; no invented pressure is needed to show a light contact.
2. If the first 16 values are in {0, 0.5, 1}, tentatively classify the pen as `binary`. Continue observing: ≥ 3 distinct values in (0, 1) upgrade it to `real`, even after sample 16. An active stroke keeps its original channels; a late upgrade applies on the next stroke.
3. With `binary`, the stroke uses the brush's _constant pressure_ and the UI shows once: "Your browser isn't reporting pen pressure". The notice links to help for Windows Ink and Linux.
4. Mouse and touch never get a pressure *channel*. A pen classified as `binary` uses the fallback unless a new contact already supplies a non-binary reading; that contact can immediately enable pressure without waiting for the session classifier to upgrade. The recorded samples hold only what the device reported. Without a channel, a stroke uses pressure 1.0, unless its brush has **velocity dynamics** (`dynamics.velocity.size`, 0–1).
   - With velocity dynamics, pressure is simulated: faster means lighter and thinner, and lines taper in over max(6, 2.5 × size) px at the start.
   - Speed comes from the recorded positions and Δt, so live drawing and replay match exactly.
   - Since 2026-12-13, at the product owner's request, this is **on** for Pencil (0.35), Ink pen (0.7) and Marker (0.3), so finger and mouse lines feel like real ink.
   - Real pen pressure always overrides it.
   - Strokes keep the brush config they were drawn with, so older strokes don't change.

## 4.3 Input → stroke pipeline

```mermaid
sequenceDiagram
  participant E as pointer events
  participant R as InputRouter
  participant P as Stroke pipeline (main)
  participant H as RenderHost
  participant D as DocStore
  E->>R: pointerdown (setPointerCapture)
  R->>P: begin(tool, brushHash, seed, layerId)
  loop each pointermove (rAF-aligned)
    E->>R: event + getCoalescedEvents() (+ predicted)
    R->>P: raw samples (canvas space, timestamps)
    P->>P: smoothing → stabilizer → append to committed path
    P->>H: appendSamples(filtered[], predictedTail[])  (transferable)
    H->>H: dab generator → stroke buffer tiles → present
  end
  E->>R: pointerup / pointercancel
  P->>P: catch-up tail, finalize, encode samples
  P->>D: transact(LOCAL) push stroke op
  D-->>H: opAdded → merge stroke buffer into layer tiles (no re-render)
```

1. **Raw samples:** `{x, y, pressure, tiltX, tiltY, twist, t}` in canvas pixels (via the inverse camera matrix), taken from coalesced events where available. Timestamps are `event.timeStamp`. Non-monotonic or fully identical samples are dropped. Same-time/position pressure, tilt or twist changes are retained; non-finite channels are rejected. See [pen input and response](PEN_INPUT.md).
2. **Smoothing** (0–100%): a one-euro filter on position. Pressure gets a light separate filter, because driver pressure is jittery at low force.
3. **Stabilization** (0–100%), two modes:
   - _Lazy/pulled string:_ the radius is in screen px.
   - _Window average:_ averages the last N samples.
   - On pointerup the tail catches up to the pen.
4. **[R2-1] Commit the filtered samples.** The op stores the output of steps 2–3. Replay never re-runs smoothing, so results don't depend on zoom, frame timing or client.
5. **Resampling** (replayed): centripetal Catmull-Rom through the committed samples, then arc-length steps at `spacing = max(0.5 px, spacing% × diameter(pressure))`. Pressure, tilt and twist are interpolated.
6. **Dab generation** (replayed): `dabs = f(committedSamples, brushParams, seed, color)`. This is a **pure function** using `mulberry32(seed ^ dabIndex)` for jitter. Airbrush emission over time uses the committed Δt values, not wall-clock time.
7. **Prediction:** the predicted tail is rendered into a separate throwaway overlay each frame. It's never committed, so a wrong prediction leaves no trace.
8. **Cancel:** `pointercancel`, or a gesture taking over (a second touch arrives within 120 ms of the first), discards the live stroke. Nothing is committed.

**Frame alignment.** Pointer samples are queued, and the render host consumes the queue once per `requestAnimationFrame`. A sample is never rendered twice, and a frame never waits on input.

## 4.4 Brush model

```ts
interface BrushParams {
  // schema version 1; hashed canonically (sorted keys, fixed float precision)
  v: 1;
  tip: {
    shape: "round" | "texture";
    textureId?: BuiltinTipId;
    roundness: number /*0.05–1*/;
    angle: number; /*deg*/
  };
  size: number; // px diameter at pressure 1 (0.5–1000)
  minSize: number; // fraction of size at pressure 0 (0–1)
  hardness: number; // 0–1, edge falloff
  opacity: number; // 0–1, ceiling for the whole stroke (applied at stroke-buffer composite)
  flow: number; // 0–1, per-dab alpha (builds up within the stroke)
  spacing: number; // fraction of current diameter (0.01–2)
  accumulate: "over" | "max"; // dab blend inside the stroke buffer ('max' = marker-like, no build-up past flow)
  dynamics: {
    pressure: {
      size: boolean;
      opacity: boolean;
      flow: boolean;
      curve: [number, number, number, number];
    };
    tilt: { size: number /*0–1*/; angle: boolean };
    rotation: "fixed" | "direction" | "tilt" | "twist";
    jitter: { size: number; angle: number; scatter: number; opacity: number };
    velocity?: { size: number }; // opt-in, off in all presets
  };
  grain?: { textureId: BuiltinGrainId; scale: number; depth: number }; // paper texture in canvas space
  airbrush?: { rate: number }; // dabs per second while stationary (time-based emission)
  smoothing: number;
  stabilization: number;
  stabilizerMode: "lazy" | "window";
  eraser: boolean; // same tip, erase blend
}
```

**Brush ≠ color.** The color is stored on the op, not in `BrushParams`, so one brush config is shared by thousands of strokes in many colors. That is what makes interning (R2-4) effective.

**Presets (Phase 3 to 4):**

| Preset             | Key settings                                                                             |
| ------------------ | ---------------------------------------------------------------------------------------- |
| Pencil             | size 4, hardness 0.85, flow 0.8, grain "paper-fine", pressure → opacity, tilt → size 0.6 |
| Pen (ink)          | size 6, hardness 1, minSize 0.15, pressure → size, smoothing 0.35, accumulate 'max'      |
| Technical pen      | size 3, hardness 1, pressure off, stabilization 0.5                                      |
| Marker             | size 22, hardness 0.9, opacity 0.75, flow 1, accumulate 'max', roundness 0.4, angle 30°  |
| Airbrush           | size 90, hardness 0, flow 0.04, spacing 0.05, pressure → flow, `airbrush.rate` 60/s      |
| Eraser (soft/hard) | round tip, hardness 0.2 or 1, `eraser: true`                                             |

Watercolor, oil and other "wet" brushes stay **out of Phase 3–4 scope**. When they come, they'll be honest approximations with sampled pickup colors stored in the op; see the earlier design notes in [Realtime §5.2](REALTIME_COLLABORATION_DESIGN.md#52-shared-document-schema-yjs).

**Pressure curve.** A cubic Bézier `(0,0)–(x1,y1)–(x2,y2)–(1,1)` is baked into a 256-entry `Float32Array` LUT, and lookups interpolate linearly. A user-global calibration curve (settings) is composed _before_ the brush curve at input time. Its effect is baked into the committed pressure values, so replay never needs the user's calibration.

## 4.5 Dab rendering

- **Instanced quads.** One instance carries `{x, y, radius, roundness, angle, alpha, hardness}`, and color is a uniform per stroke. There are ≤ 8192 instances per draw, stored in a ring buffer (`bufferSubData` into a persistent VBO, with orphaning).
- **Fragment shader:** elliptical distance `d`, then `alpha = flow × (1 − smoothstep(hardness·r, r, d))`, then a multiply by the tip texture and by the canvas-space grain texture (if any).
- **Anti-aliasing:** dabs smaller than 1 px are clamped to 1 px radius, and their alpha is scaled by the area ratio so thin pencils don't sparkle.
- **Precision:** the stroke buffer is RGBA16F when available (R2-3). Otherwise RGBA8, with a 4×4 Bayer dither of ±0.5/255 added before write.
- **Blend inside the stroke buffer:** `over` uses premultiplied `ONE, ONE_MINUS_SRC_ALPHA`; `max` uses `blendEquation(MAX)`.
- **Color space:** blending is done on **sRGB-encoded, premultiplied** values, the same model as Canvas2D and most painting apps' defaults. This gives matching exports and predictable color pickers. Linear-light blending is a possible later option; it's a renderer constant, not a document change.

## 4.6 Tiles, layers and the compositor

**Tiles.** Every raster surface is a sparse map of **256×256 tiles**. That covers layers, the stroke buffer (R2-2), selection masks and layer previews.

- `TileKey = (tx, ty)`. A canvas of W×H has ⌈W/256⌉ × ⌈H/256⌉ potential tiles. Only touched tiles are allocated.
- GPU storage: tiles live in **atlas pages**. Each page is a `TEXTURE_2D_ARRAY` of 256×256 RGBA8 with 64 slices (16 MiB per page). This cuts texture binds and lets the compositor draw all visible tiles of a layer in **one instanced draw call**.
- Transparent tiles are freed (a cheap "any alpha > 0" check on merge, using a 1×1 reduction).
- **LRU eviction** when over budget: an evicted tile is read back (`readPixels` into a PBO, asynchronously with `fenceSync`), compressed in a raster worker (LZ4-like RLE for flat areas, or `CompressionStream('deflate')`), and kept in CPU memory. It's re-uploaded on demand.

**Layers.** `{id, name, visible, opacity, blend, locked, alphaLocked, tiles}`.

- Blend modes for Phase 3: `normal`. Phase 5 adds `multiply, screen, overlay, darken, lighten, add`.
- Separable modes are implemented in the composite shader by reading the destination from a ping-pong target.
- Alpha lock is honored in the merge shader: `dst.a` is preserved.

**Compositor (per frame, only when dirty):**

```mermaid
flowchart TB
  A[Camera or layer stack changed?] -->|yes| B[Rebuild BELOW cache:<br/>background + layers under active, viewport-res]
  A -->|yes| C[Rebuild ABOVE cache:<br/>layers over active, viewport-res]
  B --> D
  C --> D
  D[Frame: draw BELOW] --> E[draw ACTIVE layer tiles<br/>⊕ live stroke buffer at brush opacity<br/>eraser: dst·(1−a)]
  E --> F[draw ABOVE] --> G[overlays: grid, selection ants,<br/>shape/transform handles, brush cursor, predicted tail]
  G --> H[present]
```

- While you're drawing, a frame is **3 textured passes plus overlays**, no matter how many layers exist. The below and above caches are viewport-sized (device pixels) and are rebuilt only on camera, visibility, opacity, blend or reorder changes, or when _another_ layer's tiles change (for example a remote op).
- **Zoomed out:** each atlas page keeps mip levels generated lazily for dirty tiles. Under 50% zoom, tiles are sampled with mipmapping (`LINEAR_MIPMAP_LINEAR`), so an 8192² canvas fits a 1500-px viewport without shimmering. Over 100% zoom, the sampler switches to `NEAREST` above 400% to show actual pixels.
- **Background:** a solid color or a checkerboard drawn by the shader (not a layer), as defined by the document's `meta.background`.

**Merge on commit.** When the stroke op is committed, the stroke buffer tiles are merged into the layer tiles. The merge applies `opacity`, erase or normal, alpha lock and the `clip` mask, using the _same shader_ replay uses. What you saw is exactly what's stored. Pre-images of the touched layer tiles are captured first, for undo (§4.10).

**Implementation notes (M2):**

- **What renders.** Tiles are rebuilt from the document's op records. M2 draws `fill` patches; strokes (M3), shapes, text, raster ops and `clip` masks (Phase 5) are counted as pending and drawn as nothing, as unknown records are.
- **PNG decoding.** Patches are decoded by the engine's own decoder (`raster/png.ts`, via `DecompressionStream`) and premultiplied in the shader, so every client gets identical pixels. `createImageBitmap` isn't used, because its premultiplication differs by engine.
- **Mips.** Built lazily per tile by 2×2 box averages into a scratch target, then copied into the atlas level. They're sampled with an explicit LOD below 50% effective zoom, with nearest sampling when pixel-aligned or at ≥ 400%.
- **Eviction.** Evicted tiles are dropped and rebuilt from the document. The CPU-side store for evicted tiles is deferred to M4, where it shares storage with keyframes. A layer whose visible tiles exceed the budget is drawn in streamed batches.
- **Background.** The checkerboard is view-anchored: 8 CSS px cells scaled by the DPR.

## 4.7 Camera, zoom and HiDPI

- The camera is `{scale, rotation, flipX, tx, ty}`, giving a `mat3` view matrix. Its inverse maps input to canvas space.
- Zoom ranges from 1% to 6400%.
  - **Steps:** 1, 2, 3, 5, 8, 12.5, 16.7, 25, 33, 50, 67, 100, 150, 200, 300, 400, 600, 800, 1200, 1600, 3200, 6400.
  - **Gestures:** the wheel zooms around the cursor (a trackpad pinch arrives as a wheel event with `ctrlKey`). A two-finger pinch zooms around the centroid. `Z`-drag scrubs the zoom.
- Pan: Space+drag, middle mouse, two-finger drag, or the Hand tool. Rotate: `R`+drag or two-finger rotate (if enabled), with 15° snapping when Shift is held. Flip horizontal is view-only.
- **HiDPI:**
  - The backing store is `contentBox × devicePixelRatio`, measured exactly with `ResizeObserver` and `devicePixelContentBoxSize` where supported.
  - The backing store is capped at 4096×4096 device px: the effective DPR is reduced on huge displays, and the UI is told.
  - Changes to `matchMedia('(resolution: …dppx)')` are watched for moving the window between monitors.
- _(M2)_ The device-pixel box is trusted only when it agrees with CSS × DPR within 1.5 px: Chromium's DPR emulation reports it in CSS px.
- Brush size is in **canvas px**. The brush cursor outline is drawn in screen space at `size × scale`, with a crosshair fallback when it's under 4 screen px.
- Coordinates: document positions are integers in 1/8 canvas px (doc §4.2). Float coordinates exist only in the renderer.

## 4.8 Tools

```ts
interface Tool {
  id: ToolId;
  cursor(s: ToolState): CursorSpec;
  options: ToolOptionsSchema;
  onPointerDown(s: Sample, ctx: ToolContext): void;
  onPointerMove(batch: Sample[], predicted: Sample[], ctx: ToolContext): void;
  onPointerUp(s: Sample, ctx: ToolContext): void;
  onCancel(ctx: ToolContext): void;
  onKey?(e: KeyEvent, ctx: ToolContext): boolean;
  onActivate?(ctx: ToolContext): void;
  onDeactivate?(ctx: ToolContext): void;
}
```

| Tool                                                                              | Behavior                                                                                                                                                                                                      | Op                                    |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| Brush (pencil, pen, marker, airbrush, custom)                                     | The §4.3 pipeline                                                                                                                                                                                             | `stroke`                              |
| Eraser                                                                            | Same pipeline with `eraser: true`; any tip                                                                                                                                                                    | `stroke`                              |
| Eyedropper (`I`, or Alt while painting)                                           | Sample the composite or the current layer: 1×1, 3×3 or 5×5 average. Uses an async readback (PBO + fence), so the main thread never stalls. Shows a loupe with before/after swatches.                          | none (sets the color)                 |
| Fill bucket (`G`)                                                                 | Raster worker flood fill on the current layer or a sample of all layers. Options: tolerance, contiguous, gap closing (dilate 0–5 px), anti-aliased edge, respect selection. The result is an RGBA patch blob. | `fill`                                |
| Rectangle, ellipse, line, polygon (`U`)                                           | Vector geometry with handles while active. Shift constrains, Alt draws from the center. Rasterized by a deterministic GPU shape shader (SDF + AA).                                                            | `shape`                               |
| Text (`T`)                                                                        | A DOM overlay editor (IME, a11y). Rasterized with **bundled** webfonts only, so every client renders identically.                                                                                             | `text`                                |
| Selection: rectangle, ellipse, lasso, polygonal lasso, magic wand (`M`, `L`, `W`) | Add, subtract or intersect. Mask = sparse R8 tiles with marching ants. Local state until used; tools that honor it put the mask blob in their op's `clip`.                                                    | none (local)                          |
| Move (`V`)                                                                        | Moves the selection or the whole layer                                                                                                                                                                        | `raster` (erase source + place patch) |
| Transform (`Ctrl/Cmd+T`)                                                          | Scale, rotate, skew, flip. GPU preview; bilinear or bicubic on commit.                                                                                                                                        | `raster`                              |
| Hand (`H`, Space), Zoom (`Z`)                                                     | View only                                                                                                                                                                                                     | none                                  |

Every op-producing tool commits **exactly one transaction**, which is one undo step.

**Phase split (approved Option A):**

- **Phase 3** implements Brush (pencil, pen, marker, airbrush), Eraser, Eyedropper, Hand and Zoom.
- **Phase 5** adds Fill, Shapes, Text, Selection, Move and Transform.
- The document format already defines every op kind, so the later tools add producers, not format changes.

## 4.9 Document integration (`DocStore`)

```ts
interface DocStore {
  readonly meta: DocMeta; // width, height, background, schemaVersion
  layers(): readonly LayerView[]; // ordered, without soft-deleted
  ops(layerId: string): readonly OpRecord[]; // canonical order
  transact(origin: "local" | "migration" | "remote", fn: (tx: DocTx) => void): void;
  undo(): boolean;
  redo(): boolean;
  canUndo(): boolean;
  canRedo(): boolean;
  on(event: "opsChanged" | "layersChanged" | "metaChanged", cb: (e: DocChange) => void): () => void;
  blobs: BlobStore; // content-addressed (doc §5)
}
```

- The Yjs implementation is in [Document format §2](DRAWING_DOCUMENT_FORMAT.md#2-container-yjs). _(M1: implemented as `YDocStore`. A `Y.Doc` runs fully in memory under Node, so engine unit tests use the real Yjs store; no second implementation was needed.)_
- **Transactions (M1):** `transact(origin, fn)` runs `fn` **once**. Each call on the transaction object is validated immediately against a simulated view, including earlier calls in the same transaction, and queued. Only when `fn` returns are the queued changes applied, in one Yjs transaction. A validation error therefore never leaves a partial change (Yjs has no rollback).
- **Local persistence (M1):** `LocalPersistence` wraps y-indexeddb (`dt-doc:<projectId>`). It reports **saved** only after confirming the write: a read-only IndexedDB transaction on the same store is ordered after every earlier write, and aborts (quota, cleared storage) are caught at the database, then repaired by a full-state rewrite. IndexedDB unavailable or blocked → **memory-only**, never "saved". It never talks to a server; the F8 drawing-started notification is wired in the web app (`lib/drawing/drawing-started.ts`).
- **Canonical render order** = the order of the layer's `ops` array. The rendered state of a tile is a fold over the ops that intersect it, in that order. That gives the same pixels on every client, give or take GPU rounding ([Perf §8.6](RENDERING_PERFORMANCE.md#86-determinism-and-golden-tests)).
- **Optimistic local rendering:** your op is already merged into the tiles. If a _concurrent_ remote op lands _before_ it in canonical order (possible only in Phase 7), the affected tiles are rebuilt (§4.10).

## 4.10 Undo / redo

**Model.** Every user action is one Yjs transaction with origin `local`. `Y.UndoManager` tracks only `local` origins, with `captureTimeout: 0` so every action is its own step. Undo deletes _your_ op from the array; redo re-inserts it. Other people's ops are never touched. Layer property changes (rename, opacity, visibility, blend, reorder, add/delete) are tracked too. Slider drags preview locally and commit one change on release.

**Render side: three tiers, fastest first.**

1. **Pre-image (O(touched tiles)).** On commit, the pre-merge contents of each touched tile are kept: GPU copies while hot, compressed CPU copies when evicted. These are held for the last 50 local ops, or 256 MiB, whichever comes first. Undoing your latest op restores pre-images when **no later op touched those tiles**. That's always true in single-user use, and usual when collaborating.
2. **Keyframe replay.** Each tile keeps **keyframes**: snapshots of the tile after op _k_. One is taken every 32 ops that touch the tile, or when replay cost passes 8 ms, within an LRU budget. Rebuilding a tile = latest keyframe before the change + replay of the ops after it that intersect the tile, found through the **per-tile op index** (tileKey → sorted op positions).
3. **Full replay** from the layer base or checkpoint. This is the cold path on load, chunked at ≤ 6 ms per frame, with the viewport's tiles first.

**Depth:** 200 steps per session. The undo stack isn't persisted across reloads (an industry-normal limitation). Long-range recovery uses document versions ([Format §7](DRAWING_DOCUMENT_FORMAT.md#7-versioning-snapshots-and-recovery)).

## 4.11 Context loss and robustness

- `webglcontextlost`: call `preventDefault()`, pause input commits (strokes in progress are cancelled), and show "Restoring canvas…".
- `webglcontextrestored`: recreate programs and atlases, then rebuild the viewport tiles first. Sources are CPU-evicted tiles, then keyframes, then replay. **The document is never at risk:** the GPU only holds caches.
- The renderer forces a context loss in tests (`WEBGL_lose_context`) to exercise this path.
- Shader compile or link failures are reported with the GPU vendor string (no user data) through the client error logger, and the app shows "Your device's graphics driver isn't supported".
- WebGL2 isn't available: the workspace shows a clear "unsupported browser" screen with the lobby still usable. There is no Canvas2D fallback renderer ([ADR-002](TECHNICAL_DECISIONS.md#adr-002-rendering-custom-webgl2)).

## 4.12 Export and thumbnails

- **Thumbnails:** the render host composites a ≤ 512-px downscale (mip-sampled), and a raster worker encodes WebP (PNG fallback). The upload goes through the existing `PUT /api/projects/[id]/thumbnail`. It happens at most every 30 s after edits stop, on leaving the workspace (with `keepalive`), and never for viewers. This replaces the Phase 2 background-only thumbnail code in `workspace-shell.tsx`.
- **PNG/JPG export** (Phase 6): uses the same renderer on an OffscreenCanvas in a worker (R2-9), rendered in strips to stay within `MAX_TEXTURE_SIZE` and memory, at 1×, 2× or 4×. Vector ops (`shape`, `text`) re-rasterize at the target scale.
- **SVG:** as in the original plan. Shapes and text become true vectors, hard pen strokes become outline paths, and everything else is embedded raster, with a disclosure in the export dialog.

## 4.13 Testing strategy (engine)

| Level                            | What                                                                                                                                                                                                                                                            | Tooling                                                                           |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Unit                             | PRNG, pressure LUT, one-euro filter, stabilizers, resampler spacing, sample codec round-trip and size, brush hashing (canonical), camera math, flood fill, dab generator determinism (identical dab arrays from identical input), op zod validation, migrations | Vitest (Node)                                                                     |
| Doc                              | Yjs `DocStore`: transactions → one undo step, undo only your own ops, blob refcounting, migration idempotence, two-doc convergence with random interleavings (property-based, fast-check-like loop without a new dependency)                                    | Vitest                                                                            |
| Render golden                    | Scripted strokes for each preset, erase, opacity/flow, alpha lock, blend modes, shape AA, fill, transform → pixel diff against goldens (per-channel tolerance 2/255, ≤ 0.1% pixels)                                                                             | Playwright Chromium headless (WebGL2 via SwiftShader/ANGLE; check flags in M0)    |
| Replay equivalence               | Live-drawn result ≡ replayed result from the stored doc (bit-exact on the same GPU)                                                                                                                                                                             | Playwright                                                                        |
| Context loss                     | Force a loss mid-session, then restore, then compare pixels                                                                                                                                                                                                     | Playwright                                                                        |
| Perf                             | Recorded input traces and a 10k-op document; frame-time p50/p95, input-to-present latency, memory                                                                                                                                                               | Perf harness page ([Perf §8.7](RENDERING_PERFORMANCE.md#87-measurement))          |
| Device matrix (manual, recorded) | Wacom on Windows Chrome, Edge and Firefox; Wacom on macOS Safari and Chrome; iPad with Apple Pencil (hover and non-hover models); Android with S Pen; Surface Pen; Linux Firefox and Chrome (pressure caveat). Mouse and touch on each.                         | Checklist in [Phase 3 plan §6](PHASE_3_IMPLEMENTATION_PLAN.md#6-testing-strategy) |

**Timelapse (2026-12-14):** `replay/timelapse.ts`.
- `planTimelapse(store)` orders the ops by time (each layer keeps its own order), caps pauses and maps each op to a video frame. It is pure and unit-tested.
- `TimelapseDoc` is a copy of the canvas with empty layers that gets the ops back frame by frame. A renderer on it draws each frame through the ordinary append path, and `exportTiles` reads the frame out.
- A stroke in progress is drawn through the live-stroke API: `beginLiveStroke`, then `DabGenerator.advance` over the sample prefix whose recorded times have been reached, then `commitLiveStroke` and the real ops. So live ≡ replay holds, and the final frame matches the canvas.
