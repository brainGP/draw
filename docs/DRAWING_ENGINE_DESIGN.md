# 4. Drawing Engine Design

Related: [Realtime](REALTIME_COLLABORATION_DESIGN.md) · [UI/UX](UI_UX_DESIGN.md) · [ADR-002](TECHNICAL_DECISIONS.md#adr-002-rendering-custom-webgl2)

The engine lives in `packages/engine`. It is framework-free TypeScript plus GLSL, and it is the core of the product.

## 4.1 Architecture

```mermaid
flowchart LR
  PE[Pointer Events<br/>coalesced + predicted] --> IN[InputRouter<br/>pointerType, palm rejection, gestures]
  IN --> TOOL[Active Tool]
  TOOL -->|brush/eraser| SP[Stroke Pipeline<br/>smoothing → stabilizer → resampler]
  SP --> DAB[Dab Generator<br/>pressure curves, tilt, jitter(seed)]
  DAB --> SB[Stroke Buffer texture]
  SB -->|on commit| OPS[Op Committer → Y.Doc]
  OPS --> DOC[(Y.Doc)]
  DOC -->|observe| REPLAY[Op Replayer]
  REPLAY --> TILES[Layer Tile Cache<br/>256px GPU textures]
  SB --> COMP[Compositor]
  TILES --> COMP
  COMP --> FB[Screen canvas]
  CAM[Camera] --> COMP
```

Main modules:
| Module | Responsibility |
|---|---|
| `input/` | Pointer capture, coalesced/predicted events, pointer-type routing, gesture recognizer (pinch, two-finger pan/rotate, tap-to-undo) |
| `stroke/` | Smoothing, stabilizer, spacing resampler, pressure-curve LUT |
| `brush/` | Brush parameter model, presets, dab generator, seeded PRNG |
| `render/` | WebGL2 context, shader programs, tile cache, stroke buffer, compositor, context-loss recovery |
| `doc/` | Yjs bindings: op encode/decode, observers, local-origin transactions, UndoManager |
| `tools/` | Tool interface and implementations |
| `camera/` | View transform, zoom/pan/rotate, fit, screen ↔ canvas mapping |
| `export/` | Worker-based composite to PNG/JPG/SVG |

## 4.2 Input pipeline (tablet support)
- The canvas has `touch-action: none`. Listeners are `pointerdown/move/up/cancel` plus `setPointerCapture`.
- **Coalesced events:** on each `pointermove` the engine reads `e.getCoalescedEvents()`, which gives 120–240 Hz stylus samples instead of 60 Hz. When that API is missing, it falls back to the event itself.
- **Predicted events:** `getPredictedEvents()` feeds only the *preview* tail. That tail is drawn into a throwaway overlay and never committed, which cuts perceived latency.
- **Sample:** `{x, y, pressure, tiltX, tiltY, twist, t, pointerType}`, converted to canvas space through the inverse camera matrix.
- **Pressure handling:**
  - `pen`: uses `e.pressure` (0–1) through the brush's pressure curve.
  - `mouse`: pressure is a constant (default 1.0, configurable as "mouse pressure"). The pressure-driven dynamics don't vary. **No velocity-based fake pressure.**
  - `touch`: the browser reports 0 or 0.5, so the engine treats it like a mouse. Some iOS devices report `force`, but finger force is not used as pressure by default; this is a setting.
  - **Unreliable pressure:** if a pen stroke's pressures are all exactly 0.5 or 0 for its first 8 samples, the engine flags "device pressure unavailable" once (a toast with a link to settings) and uses the constant.
- **Tilt:** `tiltX/tiltY` are converted to azimuth and altitude. With *Angle from tilt* on, they drive dab rotation, and with *Tilt → size* on, they drive size (pencil shading). `twist` (barrel rotation) drives rotation where available.
- **Palm rejection:** once a `pen` pointer is seen in a session, `touch` pointers are routed to gestures only (pan, zoom, rotate) and never paint. This can be toggled.
- **Gestures:**
  - Two-finger pinch zooms around the centroid, two-finger drag pans, and two-finger rotation rotates when enabled.
  - Two-finger tap = undo; three-finger tap = redo.
- **Pressure calibration:** in `/settings` you draw a few strokes and the app shows the observed min/max/histogram. A per-user global curve is stored and multiplied with each brush's curve.

## 4.3 Stroke pipeline
1. **Smoothing** (0–100%): a one-euro filter on position. It adapts, so slow movements get smoothed and fast ones stay responsive.
2. **Stabilization** (0–100%), two modes:
   - *Pulled string / lazy brush:* the ink point follows the cursor only after it moves beyond radius `r = stabilization × 40 px` (screen space).
   - *Window average:* averages the last N samples.
   - On pointerup the tail is "caught up" so the stroke ends at the pen.
3. **Resampling:** Catmull-Rom interpolation between samples, then arc-length resampling at **spacing** = `max(0.5px, spacing% × currentDiameter)`. Pressure and tilt are interpolated along the curve.
4. **Dab generation:** each resampled point yields a dab `{x, y, diameter, opacity(flow), angle, roundness, hardness, color, jitter}`.

**Determinism.** Dabs are a pure function of `(committed samples, brush params, seed, canvas size)`. Jitter, scatter and texture offsets come from `mulberry32(seed + dabIndex)`. Remote clients and replays therefore produce identical dab sequences. GPU rasterization may differ by about 1 LSB, which is acceptable (see risk R2 in the [roadmap](IMPLEMENTATION_ROADMAP.md)).

## 4.4 Brush parameter model
```ts
interface BrushParams {
  kind: BrushKind;               // 'round' | 'textured' | 'airbrush' | 'wet' | 'calligraphy'
  size: number;                  // px at pressure 1 (1–1000)
  minSizePct: number;            // size at pressure 0, as % of size (0–100)
  hardness: number;              // 0–1 (edge falloff in the dab shader)
  opacity: number;               // 0–1, ceiling for the whole stroke (applied at stroke-buffer composite)
  flow: number;                  // 0–1, per-dab alpha (builds up within the stroke)
  spacing: number;               // % of diameter (1–200)
  smoothing: number;             // 0–1
  stabilization: number;         // 0–1
  stabilizerMode: 'lazy'|'window';
  angle: number;                 // deg, base dab angle
  roundness: number;             // 0.05–1 (ellipse ratio)
  rotation: 'fixed'|'direction'|'tilt'|'twist';
  pressure: { size: boolean; opacity: boolean; flow: boolean; curve: [x1,y1,x2,y2] }; // cubic Bézier → 256-entry LUT
  tilt: { size: number; angle: boolean };
  jitter: { size: number; angle: number; scatter: number; opacity: number };
  texture?: { id: string; scale: number; depth: number };   // grain texture (built-in set in MVP)
  wet?: { dilution: number; pickup: number; edgeDarkening: number }; // watercolor/oil approximation
  blend: 'normal'|'erase'|'multiply';
}
```
A stroke op stores a **snapshot of BrushParams**, never a preset reference, so later edits to a preset never change existing artwork.

## 4.5 Brush presets
| Preset | Key settings |
|---|---|
| Pencil | size 4, hardness 0.8, flow 0.9, grain texture, pressure→opacity, tilt→size |
| Hard pencil (2H) | size 2, hardness 1, opacity 0.6, grain texture strong, pressure→opacity |
| Soft pencil (4B) | size 6, hardness 0.5, flow 0.7, grain, pressure→size+opacity, tilt shading |
| Ink pen | size 6, hardness 1, minSize 10%, pressure→size, smoothing 0.4 |
| Technical pen | size 3, hardness 1, constant width (pressure off), stabilization 0.5 |
| Marker | size 20, hardness 0.9, opacity 0.7, flow 1, multiply-like buildup within the stroke buffer, roundness 0.4, angle 30° |
| Airbrush | size 80, hardness 0, flow 0.05, spacing 5%, pressure→flow, continuous emission while held (time-based dabs, still seeded and deterministic from Δt) |
| Watercolor | wet: low flow, edge darkening at stroke-buffer composite, dilution, slight color pickup from the layer below the stroke start; *approximation* |
| Oil brush | textured bristle dab, pickup samples the layer color under each dab and mixes it into the brush color; *approximation* |
| Calligraphy | roundness 0.15, fixed angle 45° or rotation from twist, pressure→size |
| Custom | any of the above with user-saved params (BrushPreset collection) |

**Watercolor and oil are honest approximations.** They model buildup, edge darkening and color pickup, not fluid simulation. Color pickup reads from the layer's rendered tile cache at stroke start and is stored in the op (the sampled colors) so replay stays deterministic regardless of what other users painted concurrently.

## 4.6 Renderer (WebGL2, tiles, layers)
- **Context:** one WebGL2 context on the screen canvas (`premultipliedAlpha: true`, `desynchronized: true` where supported for lower latency, `preserveDrawingBuffer: false`).
- **Tile cache:** each layer is a sparse grid of 256×256 RGBA8 textures. Only tiles that have content are allocated, so a mostly empty 8192² layer costs little.
- **Stroke buffer:** a separate texture (bbox-sized, growing) where the current stroke's dabs accumulate at **flow** with "max" or "over" blending depending on the brush. When displayed and committed, it is composited onto the layer at **opacity**. This gives the classic opacity/flow behaviour: a single stroke never exceeds its opacity, and overlapping strokes build up.
- **Dab shader:** an instanced quad per dab. The fragment shader computes the elliptical distance, then a hardness falloff (smoothstep), then a texture grain multiply. Batches hold up to 4096 dabs per draw call.
- **Erase:** dabs go into the stroke buffer and are composited with `destination-out` (an alpha-subtract blend).
- **Compositor:** each frame it walks the visible layers bottom to top. For each visible tile in the viewport it draws the tile texture with the camera transform, layer opacity and blend mode. Normal, multiply, screen and overlay are done in a shader that ping-pongs through an FBO when needed. The active stroke buffer is inserted above its layer.
- **Dirty rendering:** the engine renders only when the camera, a tile or the stroke buffer changed, via a rAF loop that idles otherwise.
- **Replay:** remote ops and doc load decode the op and run the same dab generator into a scratch stroke buffer, then composite into the tiles. Big loads run in chunks (about 6 ms/frame) with a progress indicator. Checkpoint tiles load first, as WebP decoded through `createImageBitmap` and then `texImage2D`.
- **Undo (render side):** undo removes the op from the doc, which invalidates the tiles in the op's bbox. Those tiles are rebuilt from the nearest checkpoint tile plus the ops whose bbox intersects them. A per-tile op index (an R-tree-lite bucket grid) keeps this cheap. **The whole artwork is never re-flattened.**
- **Memory budget:** at most about 512 MB of GPU tiles on desktop and 192 MB on iOS. Above that, LRU tiles that aren't in the viewport are evicted to `ImageBitmap` copies in CPU memory and re-uploaded on demand.
- **Context loss:** on `webglcontextlost` the engine pauses. On `webglcontextrestored` it rebuilds programs and re-uploads tiles from the CPU mirror or by replaying from the doc. No data is lost because the doc is the source of truth.
- **Fallback:** if WebGL2 isn't available (now rare), the app shows an "unsupported browser" message. A full Canvas2D renderer is not planned for the MVP (see [ADR-002](TECHNICAL_DECISIONS.md#adr-002-rendering-custom-webgl2)).

## 4.7 Viewport, camera & HiDPI
- The camera holds `{scale, rotation, tx, ty}`, and the 3×3 matrix is applied in the compositor.
- Wheel zooms at the cursor (Ctrl/pinch-trackpad `ctrlKey` is handled), from 1% to 6400%. Space+drag or middle-drag pans, and R+drag rotates.
- Fit to screen, 100%, reset rotation and flip horizontal are view-only actions.
- **HiDPI:** the backing store is `clientWidth × devicePixelRatio`. A `ResizeObserver` with `devicePixelContentBoxSize` gives exact pixels. Brush size is in canvas pixels, and the cursor outline is drawn in screen pixels.
- **Workspace:** a configurable bounded canvas (W×H set per project, resizable by the owner with an anchor), surrounded by a neutral pasteboard. An infinite canvas is *not* in the MVP: export and thumbnails need bounds, and it complicates tile limits. The tile system would allow it later.
- **Grid and guides:** an overlay pass draws a grid (size and color configurable, shown above a zoom threshold), plus ruler guides with snapping for shapes and transform.
- **Background:** the project background (color or transparent checkerboard) is a non-layer setting, and exports can include or exclude it.

## 4.8 Tools
Every tool implements:
```ts
interface Tool { id; cursor(state): CursorSpec; options: ToolOptionsSchema;
  onPointerDown(s: Sample, ctx); onPointerMove(samples: Sample[], ctx); onPointerUp(s, ctx);
  onKey?(e, ctx); onActivate?(); onDeactivate?(); }
```
| Tool | Behaviour | Op produced |
|---|---|---|
| Brush | Stroke pipeline (§4.3) | `stroke` |
| Eraser | Same pipeline with any brush tip and `blend:'erase'` | `stroke` (erase) |
| Eyedropper | Reads the composite (or the current layer) pixel through `readPixels` of a 1×1 or 3×3/5×5 average. Alt+click from the brush tool. | none (sets the color) |
| Fill bucket | Runs in a worker: flood fill on the target layer (or the sample-all-layers composite), with tolerance, contiguous on/off, gap closing (dilate 0–5 px) and antialiasing. The result is a raster patch (bbox + WebP), uploaded first and then committed. | `fill` {patchFileId, bbox} |
| Selection | Rectangle, ellipse and lasso (polygonal or freehand). Modes: add, subtract, intersect. Rendered as a mask texture with marching ants. Selection is **local UI state**, not shared, though it is shown to others in awareness as a dashed outline. | none |
| Move | Moves the selection contents (or the whole layer). On commit, the moved pixels become a patch and the source area gets an erase patch. | `rasterEdit` {erase bbox, patch, offset} |
| Transform | Free transform (scale, rotate, skew; Shift to constrain) on a selection or layer, previewed on the GPU. Bilinear or bicubic resampling on commit. | `rasterEdit` (patch) |
| Rectangle / Ellipse (circle with Shift) / Line / Polygon | Vector shapes with stroke width/color, fill on/off and antialiasing, rasterized deterministically. They stay editable until deselected (handles), then commit. | `shape` {type, points, style} |
| Text | A DOM overlay editor (contenteditable) for IME and accessibility. On commit the text is rasterized with the chosen font, which must be a bundled webfont so all clients render it identically. | `text` {string, font, size, color, transform} |
| Hand | Pans (also Space); double-click fits the view | none |

**Vector-native ops** (`shape`, `text`, pen-type `stroke`) keep their geometry. That enables SVG export and editing shapes before commit.

## 4.9 Undo/redo (engine side)
- Every user action produces exactly **one Yjs transaction** with origin `LOCAL`: one stroke, one fill, or one layer change. A layer rename is a single change. An opacity slider drag is coalesced into one transaction on release, with a live preview while dragging.
- `Y.UndoManager(scope=[layersArray, layerMaps, opsArrays], { trackedOrigins: new Set([LOCAL]), captureTimeout: 0 })`.
- Undo removes or restores *your* ops only. Other users' work is never undone; see [Realtime §5.6](REALTIME_COLLABORATION_DESIGN.md#56-undoredo-semantics).
- History depth is 200 steps per session. The undo stack is session-local and is not persisted across reloads (an industry-normal limitation). Version snapshots cover long-range recovery.

## 4.10 Export
- **PNG/JPG:**
  - Composited in a Worker on `OffscreenCanvas` at 1×, 2× or 4× (capped at 16384² and 268 MP). Upscaled exports re-render vector ops at the target resolution, and raster patches and checkpoints are resampled.
  - Large exports are rendered in strips to stay within memory limits.
  - JPG takes a quality setting and flattens transparency onto the background.
  - Optional "include background" for PNG.
  - The file is downloaded via a Blob URL.
- **SVG:**
  - `shape` and `text` ops export as real `<path>`/`<text>` elements (text is converted to outlines with the bundled font for fidelity).
  - Hard round pen strokes (ink, technical) export as variable-width outline paths: the stroke envelope is computed from the dab radii.
  - Textured, airbrush, wet and fill content is exported as embedded `<image>` per layer.
  - The export dialog states which layers are vector and which are raster. **It does not claim full vector fidelity.**
- **Project file:** "Download .dtproj" saves the zstd-compressed Yjs state plus referenced patches in a zip. This is planned for a later phase; it is a backup and portability aid.

## 4.11 Performance budgets & techniques
| Budget | Target |
|---|---|
| pointermove handler | < 1 ms (no allocation; pooled sample arrays) |
| Dab render per frame | ≤ 4 ms for 2,000 dabs |
| Composite per frame | ≤ 6 ms (4K viewport, 20 layers, tile culling) |
| Remote op replay | chunked ≤ 6 ms/frame |
| Memory | §4.6 budgets |

Techniques:
- Instanced dabs, tile culling, dirty-rect redraw, and an idle rAF loop.
- Typed arrays everywhere on the hot path.
- Workers for encoding, fill and export.
- `desynchronized` canvas.
- Predicted-point preview.
- Thumbnails generated in a worker at most every 30 s.

## 4.12 Engine testing
- **Unit (Vitest):** pressure LUT, one-euro filter, resampler spacing, seeded PRNG determinism, sample encoder round-trip, flood fill, camera math, SVG stroke envelope.
- **Golden-image tests:** headless Chromium through Playwright with SwiftShader WebGL2. Brushes on fixed sample scripts are rendered, then pixel-diffed against goldens with a tolerance.
- **Perf harness:** a page that replays a recorded 10k-op document and reports frame times. CI flags a regression above 20%.
- **Manual device matrix:** Wacom on Windows/Chrome, macOS/Safari, iPad + Apple Pencil, Android + S-Pen, Surface Pen/Edge, and Linux/Firefox (the expected pressure caveat).
