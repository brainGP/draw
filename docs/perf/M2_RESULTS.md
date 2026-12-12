# Phase 3 · M2 results: renderer core

Recorded 2026-12-12 on the development machine (Apple M2, macOS 27.0.1), using Playwright 1.66.0's browser builds in headless mode. **These are correctness checks plus timings for this machine only. They are not the T2 sign-off** ([Perf §8.2](../RENDERING_PERFORMANCE.md#82-reference-devices-and-tiers)), and they say nothing about real-device performance.

## 1. Exit criteria (Phase 3 plan §5, M2)

| Criterion                                      | Result                                                                                   | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Static generated doc renders                   | ✅ **Pass** in Chromium, Firefox and WebKit                                              | `apps/web/e2e/engine-render.spec.ts`: whole frames compared with a CPU reference compositor (`render/reference.ts`) at a pixel-aligned camera, ≤ 0.1% of pixels may differ by > 2/255. Covered: opaque and transparent (checkerboard) backgrounds; layer visibility, opacity and order; every active-layer split of the below/above caches; DPR 2; 4× and 8× zoom (nearest); 20% zoom (mips, mean-color check); rotation; a 6-tile GPU budget (eviction and rebuild). |
| Zoom/pan at 60 fps on T2 for 4096² × 10 layers | ⚠️ **Not verified: needs the T2 reference device** (Windows laptop with Intel Iris Xe).  | The scene and the measurement exist (`/dev/render?scene=perf`, Playwright test "zoom/pan timing"). Numbers for this machine are in §2.                                                                                                                                                                                                                                                                                                                                |
| Forced context loss restores identical pixels  | ✅ **Pass, bit-exact** (0 differing pixels, max delta 0) in Chromium, Firefox and WebKit | Same spec: `WEBGL_lose_context.loseContext()` → status "restoring" → `restoreContext()` → every tile rebuilt from the document → frame identical to the one before the loss, and still matches the CPU reference.                                                                                                                                                                                                                                                     |

**Mutation checks (run, then reverted):**

- Keeping the "tile ready" set across a context loss: the context-loss test failed.
- Not premultiplying patches: the reference test failed (22% of pixels wrong).
- A GL state-cache bug found while building (texture uploads reaching the wrong unit) was caught by the reference test before the fix.

## 2. Zoom/pan timing on this machine (headless, not T2)

Scene: 4096 × 4096, 10 layers, ~40% coverage per layer (260 `fill` ops, 6 distinct 512² patches), giving 1,296 resident tiles. The T2 tile budget is 1,535 tiles. The scripted run is 240 frames: from "fit" to 400% and back while panning.

| Browser build (GPU as reported)                   | Frame interval p50 / p95 / max | Renderer CPU per frame p50 / p95 / max | Evictions |
| ------------------------------------------------- | ------------------------------ | -------------------------------------- | --------- |
| Chromium (SwiftShader, **software** GL)           | 16.7 / 21.2 / 126 ms           | 0.1 / 0.5 / 1.5 ms                     | 0         |
| Firefox 162 ("ANGLE Metal, Apple M1, or similar") | 17 / 20 / 25 ms                | 1 / 3 / 5 ms                           | 0         |
| WebKit 27.2 ("Apple GPU", DPR 2)                  | 17 / 36 / 105 ms               | 1 / 2 / 4 ms                           | 0         |

How to read this:

- Values vary by a few ms between runs: a later run gave Firefox p95 19 ms (max 31) and WebKit p95 35 ms (max 47).
- Headless rAF timing isn't display-synced, and the CPU column measures command submission, not GPU completion. The intervals show the scene is near frame rate on an Apple-silicon machine (tier T1), but they **don't establish P5** on any tier.
- WebKit's p95 includes the first zoom-out, when mips for all 1,296 tiles are built lazily (≈ 8 small passes per tile). Spreading mip builds over frames is a follow-up (§4).
- Sign-off needs the T2 laptop (and T3 for its own P5 target), with display-synced timing.

## 3. What M2 implements

| Plan item                          | Implementation                                                                                                                                                                                                            |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GL state cache                     | `render/state.ts`: program, VAO, framebuffer, viewport, blend, texture units, samplers and clear color; reset on context restore                                                                                          |
| Atlas pages                        | `TEXTURE_2D_ARRAY` 256² × 64 slices, RGBA8, 9 mip levels, created lazily; one instanced draw per layer per page                                                                                                           |
| Tile cache                         | `render/tiles.ts` `TileResidency`: slots up to a tier budget, LRU eviction of unpinned tiles; streaming draws when one layer's visible tiles exceed the budget                                                            |
| Compositor with below/above caches | Viewport-sized RGBA8 caches, rebuilt only on camera, stack or non-active-layer changes; frame = BELOW + active-layer tiles + ABOVE; dirty-only rAF loop; ≤ 6 ms of tile rasterization per frame                           |
| Camera + HiDPI                     | `camera/camera.ts` (zoom 1–6400% with presets, zoom/rotate/flip about a point, fit, fill, visible rect); `camera/viewport.ts` (device-pixel backing store, 4096² cap with reduced effective DPR, resolution-change watch) |
| Background                         | Solid color or view-anchored checkerboard in a shader; the area outside the artboard is transparent                                                                                                                       |
| Context-loss recovery              | `webglcontextlost` → status "restoring", caches dropped; `webglcontextrestored` → resources recreated, tiles rebuilt from the document, viewport first; "ready" after the first complete frame                            |

**Tile content in M2.** Tiles are rebuilt from the document's op records. M2 draws `fill` ops: lossless PNG patches at integer offsets, premultiplied in the shader. Every other kind is **counted as pending, drawn as nothing, and never altered**:

- `stroke`: needs the dab shader, M3.
- `shape`, `text`, `raster`, and ops with a `clip` mask: Phase 5, with their tools.

Unknown and invalid records are handled the same way (format §7). The generated test documents therefore use `fill` patches.

## 4. Deviations, decisions and follow-ups

- **Own PNG decoder (no new dependency).** `raster/png.ts` decodes PNG with the platform's `DecompressionStream`. `createImageBitmap`/Canvas2D premultiply, and may color-convert, differently per engine, which would break identical pixels across clients. WebP-lossless patches are accepted by the blob store but **not decoded yet**; they report as an error and are drawn as nothing. No producer writes WebP today.
- **Decoding runs on the calling thread in M2.** The raster-worker pool (Engine §4.1) takes it over when workers land.
- **Eviction drops tiles; they're rebuilt from the document.** The design's CPU-side store for evicted tiles (async PBO readback, compressed) is **not in M2**. It shares its storage and budget with the M4 undo keyframes, so it lands with them. Correctness doesn't depend on it, as the tiny-budget test shows; cost under memory pressure does.
- **Explicit LOD.** Mips are sampled with an LOD computed from the camera scale, not from derivatives. They're used below 50% effective zoom. Sampling is nearest when pixel-aligned or at ≥ 400%.
- **Tile budgets include mips.** A resident tile costs ≈ 341 KiB with its mip chain, so the tier tile counts are: T1 2,303, T2 1,535, T3 767, T4 479 (Perf §8.4 updated).
- **Device-pixel box sanity check.** Under Chromium's DPR emulation, `devicePixelContentBoxSize` reports CSS px. The engine trusts that box only when it agrees with CSS × DPR within 1.5 px.
- **No `RenderHost` / worker host yet.** The renderer runs wherever a WebGL2 context exists and uses no DOM APIs beyond the canvas's context events. The host interface and the worker experiment are M6, as planned.
- **Follow-ups:**
  - Spread mip generation across frames (WebKit's first zoom-out spike).
  - Count missing blobs per op rather than per tile build.
  - Show a "loading" hatch for missing blobs (Phase 6, when blobs come from the server).
