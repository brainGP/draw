# Phase 3 · M3 results: input, strokes and dabs

Recorded 2026-12-12 on the development machine (Apple M2, macOS 27), using Playwright 1.66.0's browser builds in headless mode. **No real pen hardware was available.** Pen input in these tests is synthetic. Timings are for this machine only and are **not the T2 sign-off** ([Perf §8.2](../RENDERING_PERFORMANCE.md#82-reference-devices-and-tiers)).

## 1. What M3 added

| Piece | Where |
|---|---|
| InputRouter: one drawing pointer, coalesced events, capture, `pointercancel`/`lostpointercapture` cancel, camera inverse cached per stroke | `packages/engine/src/input/router.ts` |
| Pen observation and pressure classification (Engine §4.2): histogram of the first 16 samples per pen stroke; `binary` → constant pressure + one-time "Pen pressure unavailable" notice; never inferred from the user agent | `input/pressure.ts` |
| Filters: drop non-finite / non-monotonic / duplicate samples, one-euro smoothing, light pressure filter, lazy stabilizer (string length in screen px) with catch-up on pointerup. The window stabilizer stays Phase 4 (plan §3) | `stroke/filters.ts` |
| Quantized sample buffer holding exactly the SMP1-decoded values (live ≡ replay at the data level, R2-1) | `stroke/samples.ts` |
| Dab generator: centripetal Catmull-Rom, arc-length spacing `max(0.5, spacing × diameter(pressure))`, pressure curve LUT, tilt size/rotation, direction/twist rotation, seeded jitter (`seed ^ dabIndex`), airbrush emission from committed Δt, sub-pixel clamp. IEEE-exact arithmetic for positions and sizes (no `Math.hypot`) | `brush/dabs.ts` |
| Dab shader (instanced, ≤ 8192 per draw), merge shader | `render/shaders/dab.{vert,frag}`, `merge.frag` |
| Tiled stroke buffer (RGBA16F when renderable, else RGBA8 + 4×4 Bayer dither), live dabs drawn at frame time, preview over the active layer, merge on commit, replay per tile on rebuild, context loss mid-stroke | `render/renderer.ts` |
| Render plan: stroke ops become sources (continuation ops joined); eraser, texture tips, grain and velocity dynamics are counted as **pending (M4/later)**, never approximated | `render/sources.ts` |
| Brush tool: channels from what the device reported, SMP1 encoding, ops split at 65,535 samples (continuations), one local transaction = one undo step | `tools/brush-tool.ts` |
| CPU reference for strokes (float and RGBA8 stroke buffers) | `render/reference.ts` |
| `/dev/draw` harness (in-memory doc, nothing saved) and pen-trace recorder (downloads a JSON file; nothing uploaded) | `apps/web/app/(dev)/dev/draw`, `components/dev/draw-harness.tsx` |

No document-format change: stroke ops use the M1 schema as is.

## 2. Exit criteria (Phase 3 plan §5, M3)

| Criterion | Result | Evidence |
|---|---|---|
| Mouse and pen drawing | ✅ **Mouse: pass** (Playwright's real mouse input in all three browsers). ⚠️ **Pen: synthetic only** — constructed `PointerEvent`s in all three browsers, plus Chromium DevTools `Input.dispatchMouseEvent` with `pointerType: "pen"`, force and tilt. **Real pen hardware: NOT VERIFIED.** | `apps/web/e2e/engine-draw.spec.ts` |
| live ≡ replay bit-exact (golden) | ✅ **Pass** in Chromium, Firefox and WebKit: 0 differing pixels, max delta 0, between the live-merged frame and a full rebuild from the document. Covers 6 test brushes (pressure size, soft low-flow, jitter/scatter, flat direction-rotated, `max` accumulate, airbrush), mouse and synthetic pen, tile edges, a context loss mid-stroke, lazy-stabilized and 1,500-sample strokes, and the RGBA8 fallback. Goldens: dab-stream hashes pinned under Node and **identical in all three browsers**. | E2E spec; `packages/engine/test/stroke.test.ts`, `brush-tool.test.ts` |
| P2 met on the dev machine | ✅ **Pass where the dev machine's GPU is used:** Chromium on Metal and Firefox. ⚠️ Default headless Chromium uses SwiftShader (software) and WebKit headless drops frames even when idle — see §3. | E2E "drawing frame times" |
| P3 met on the dev machine | ✅ **Pass:** 0 bytes allocated in engine frames per input event in steady state (V8 sampling heap profiler, including collected objects); ≈ 0.001 ms per event. | `packages/engine/test/brush-tool.test.ts` "P3" |
| Pressure classification tests with recorded traces | ⚠️ **NOT VERIFIED.** Classifier tests pass on synthetic, driver-shaped traces (analog, constant 0.5, 0/1, coarse levels, short taps, upgrades). No recorded traces exist yet: the recorder is in `/dev/draw` and `test/fixtures/pen-traces/README.md` explains how to add them; the test runs every trace found there. | `packages/engine/test/pressure.test.ts` |

**Reference comparisons (CPU vs GPU, ≤ 0.1% of pixels may differ by > 2/255):** RGBA16F stroke buffer: 0 bad pixels, max delta 2 (all browsers). RGBA8 + dither fallback: 0 bad pixels, max delta 1. The first RGBA8 comparison failed (1.4% of pixels, up to 13/255) because the reference accumulated dabs in float; it now models the GPU path exactly (dithered alpha, 8-bit storage after every dab blend). The tolerance was not changed.

**Mutation checks (run, then reverted):** reintroducing `Math.hypot` in the filter's hot path made the P3 test fail (1.4 MB attributed to `stroke/filters.ts`). While building, the live/replay test caught `-0` vs `0` coordinates (which flip `atan2`), and the P3 test caught per-event boxing of doubles passed as call arguments; both were fixed.

## 3. P2: drawing frame times on this machine (headless, not T2)

Scene: 4096 × 4096, 20 layers, ~40% coverage each, T2 tile budget, 200 px brush (spacing 5%), 2 pointer events per frame, 240 frames at 100% zoom. "Idle" is the same number of frames with nothing drawn.

| Browser (GPU as reported) | Interval p50 / p95 / p99 / max | Idle p95 / p99 | CPU per frame p95 / max | Frames > 25 ms |
|---|---|---|---|---|
| Chromium, `--use-angle=metal` (Apple M2) | 16.7 / 17.1 / 17.7 / 20.1 ms | 17.0 / 17.4 | 0.3 / 2.6 ms | 0 |
| Firefox ("Apple M1, or similar": masked) | 17 / 18 / 18–23 / 27 ms | 18 / 18–19 | 1 / 4–6 ms | 1 |
| Chromium default (SwiftShader, software) | 16.7 / 17.5 / 19–48 / 125–165 ms | 17.5 / 17.7 | 0.2 / 2.6 ms | 1–5 |
| WebKit ("Apple GPU", DPR 2) | 17 / 31–37 / 37–43 / 48–65 ms | 31–35 / 33–37 | 1 / 3–4 ms | 22–31 (idle: 32–54) |

- Ranges are over several runs.
- P2 (≤ 16.7 ms typical, p99 ≤ 25 ms) holds with the real GPU. The renderer's own CPU time stays ≤ 4 ms everywhere.
- WebKit headless misses frames with **nothing to draw**, so its numbers measure the browser environment, not the engine.
- Commit (merging the stroke into layer tiles) took 3–31 ms in one frame.
- Measured at 100% zoom only; see §4.

## 4. Findings and limits

- **M2 tile-budget livelock (open; not an M3 change).** When the visible tiles of all layers exceed the GPU tile budget (this 20-layer scene zoomed out to fit: up to 5,120 tiles, budget 1,535), every cache rebuild evicts tiles the previous partial rebuild made, so the renderer never becomes idle. Measured: evictions passed 5,000 in 6 s, idle never reached. A progressive cache build (keep partial caches between frames, or use reduced-resolution tiles when zoomed out) is needed. It's a renderer-core change for review.
- **Live preview at layer opacity < 1** is an approximation: the stroke is drawn over the layer rather than inside it. The committed result is exact.
- **Stroke-buffer memory:** the live stroke allocates one 256² tile per tile it touches (RGBA16F: 512 KiB each). It isn't capped; one 64-slice page is kept between strokes.
- **Not in M3:** the predicted-tail overlay (not in the M3 deliverables or exit criteria), gestures and palm rejection (M6), presets / eraser / texture tips / grain (M4), the window stabilizer and velocity dynamics (Phase 4).
- **Cross-engine math:** positions and sizes use only IEEE-exact operations; `Math.atan2` (rotation dynamics) is the one transcendental. The dab hashes match in Node, Chromium, Firefox and WebKit.
- **Real pen hardware, recorded pen traces and T2 sign-off remain open.**

## Update (M4): tile-budget livelock fixed
The fit-zoom livelock recorded above is fixed in M4 by progressive cache builds. The 4096², 20-layer scene now reaches idle in Chromium, Firefox and WebKit, and its settled frame equals a full rebuild. See [M4_RESULTS.md](M4_RESULTS.md).
