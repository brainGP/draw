# Phase 3 · M3 results: input, strokes and dabs

Recorded 2026-12-12 on the development machine (Apple M2, macOS 27), using Playwright 1.66.0's browser builds in headless mode. **No real pen hardware was available.** Pen input in these tests is synthetic. Timings are for this machine only and are **not the T2 sign-off** ([Perf §8.2](../RENDERING_PERFORMANCE.md#82-reference-devices-and-tiers)).

## 1. What M3 added

| Piece                                                                                                                                                                                                                                                                                                                           | Where                                                            |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| InputRouter: one drawing pointer, coalesced events, capture, `pointercancel`/`lostpointercapture` cancel, camera inverse cached per stroke                                                                                                                                                                                      | `packages/engine/src/input/router.ts`                            |
| Pen observation and pressure classification (Engine §4.2): histogram of the first 16 samples per pen stroke; `binary` → constant pressure + one-time "Pen pressure unavailable" notice; never inferred from the user agent                                                                                                      | `input/pressure.ts`                                              |
| Filters: drop non-finite / non-monotonic / duplicate samples, one-euro smoothing, light pressure filter, lazy stabilizer (string length in screen px) with catch-up on pointerup. The window stabilizer stays Phase 4 (plan §3)                                                                                                 | `stroke/filters.ts`                                              |
| Quantized sample buffer holding exactly the SMP1-decoded values (live ≡ replay at the data level, R2-1)                                                                                                                                                                                                                         | `stroke/samples.ts`                                              |
| Dab generator: centripetal Catmull-Rom, arc-length spacing `max(0.5, spacing × diameter(pressure))`, pressure curve LUT, tilt size/rotation, direction/twist rotation, seeded jitter (`seed ^ dabIndex`), airbrush emission from committed Δt, sub-pixel clamp. IEEE-exact arithmetic for positions and sizes (no `Math.hypot`) | `brush/dabs.ts`                                                  |
| Dab shader (instanced, ≤ 8192 per draw), merge shader                                                                                                                                                                                                                                                                           | `render/shaders/dab.{vert,frag}`, `merge.frag`                   |
| Tiled stroke buffer (RGBA16F when renderable, else RGBA8 + 4×4 Bayer dither), live dabs drawn at frame time, preview over the active layer, merge on commit, replay per tile on rebuild, context loss mid-stroke                                                                                                                | `render/renderer.ts`                                             |
| Render plan: stroke ops become sources (continuation ops joined); eraser, texture tips, grain and velocity dynamics are counted as **pending (M4/later)**, never approximated                                                                                                                                                   | `render/sources.ts`                                              |
| Brush tool: channels from what the device reported, SMP1 encoding, ops split at 65,535 samples (continuations), one local transaction = one undo step                                                                                                                                                                           | `tools/brush-tool.ts`                                            |
| CPU reference for strokes (float and RGBA8 stroke buffers)                                                                                                                                                                                                                                                                      | `render/reference.ts`                                            |
| `/dev/draw` harness (in-memory doc, nothing saved) and pen-trace recorder (downloads a JSON file; nothing uploaded)                                                                                                                                                                                                             | `apps/web/app/(dev)/dev/draw`, `components/dev/draw-harness.tsx` |

No document-format change: stroke ops use the M1 schema as is.

## 2. Exit criteria (Phase 3 plan §5, M3)

| Criterion                                          | Result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Evidence                                                              |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Mouse and pen drawing                              | ✅ **Mouse: pass** (Playwright's real mouse input in all three browsers). ⚠️ **Pen: synthetic only** — constructed `PointerEvent`s in all three browsers, plus Chromium DevTools `Input.dispatchMouseEvent` with `pointerType: "pen"`, force and tilt. **Real pen hardware: NOT VERIFIED.**                                                                                                                                                                                                         | `apps/web/e2e/engine-draw.spec.ts`                                    |
| live ≡ replay bit-exact (golden)                   | ✅ **Pass** in Chromium, Firefox and WebKit: 0 differing pixels, max delta 0, between the live-merged frame and a full rebuild from the document. Covers 6 test brushes (pressure size, soft low-flow, jitter/scatter, flat direction-rotated, `max` accumulate, airbrush), mouse and synthetic pen, tile edges, a context loss mid-stroke, lazy-stabilized and 1,500-sample strokes, and the RGBA8 fallback. Goldens: dab-stream hashes pinned under Node and **identical in all three browsers**. | E2E spec; `packages/engine/test/stroke.test.ts`, `brush-tool.test.ts` |
| P2 met on the dev machine                          | ✅ **Pass where the dev machine's GPU is used:** Chromium on Metal and Firefox. ⚠️ Default headless Chromium uses SwiftShader (software) and WebKit headless drops frames even when idle — see §3.                                                                                                                                                                                                                                                                                                  | E2E "drawing frame times"                                             |
| P3 met on the dev machine                          | ✅ **Pass:** 0 bytes allocated in engine frames per input event in steady state (V8 sampling heap profiler, including collected objects); ≈ 0.001 ms per event.                                                                                                                                                                                                                                                                                                                                     | `packages/engine/test/brush-tool.test.ts` "P3"                        |
| Pressure classification tests with recorded traces | ⚠️ **NOT VERIFIED.** Classifier tests pass on synthetic, driver-shaped traces (analog, constant 0.5, 0/1, coarse levels, short taps, upgrades). No recorded traces exist yet: the recorder is in `/dev/draw` and `test/fixtures/pen-traces/README.md` explains how to add them; the test runs every trace found there.                                                                                                                                                                              | `packages/engine/test/pressure.test.ts`                               |

**Reference comparisons (CPU vs GPU, ≤ 0.1% of pixels may differ by > 2/255):** RGBA16F stroke buffer: 0 bad pixels, max delta 2 (all browsers). RGBA8 + dither fallback: 0 bad pixels, max delta 1. The first RGBA8 comparison failed (1.4% of pixels, up to 13/255) because the reference accumulated dabs in float; it now models the GPU path exactly (dithered alpha, 8-bit storage after every dab blend). The tolerance was not changed.

**Mutation checks (run, then reverted):** reintroducing `Math.hypot` in the filter's hot path made the P3 test fail (1.4 MB attributed to `stroke/filters.ts`). While building, the live/replay test caught `-0` vs `0` coordinates (which flip `atan2`), and the P3 test caught per-event boxing of doubles passed as call arguments; both were fixed.

## 3. P2: drawing frame times on this machine (headless, not T2)

Scene: 4096 × 4096, 20 layers, ~40% coverage each, T2 tile budget, 200 px brush (spacing 5%), 2 pointer events per frame, 240 frames at 100% zoom. "Idle" is the same number of frames with nothing drawn.

| Browser (GPU as reported)                | Interval p50 / p95 / p99 / max   | Idle p95 / p99 | CPU per frame p95 / max | Frames > 25 ms      |
| ---------------------------------------- | -------------------------------- | -------------- | ----------------------- | ------------------- |
| Chromium, `--use-angle=metal` (Apple M2) | 16.7 / 17.1 / 17.7 / 20.1 ms     | 17.0 / 17.4    | 0.3 / 2.6 ms            | 0                   |
| Firefox ("Apple M1, or similar": masked) | 17 / 18 / 18–23 / 27 ms          | 18 / 18–19     | 1 / 4–6 ms              | 1                   |
| Chromium default (SwiftShader, software) | 16.7 / 17.5 / 19–48 / 125–165 ms | 17.5 / 17.7    | 0.2 / 2.6 ms            | 1–5                 |
| WebKit ("Apple GPU", DPR 2)              | 17 / 31–37 / 37–43 / 48–65 ms    | 31–35 / 33–37  | 1 / 3–4 ms              | 22–31 (idle: 32–54) |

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

## Review (2026-12-12): vanishing strokes, discarded strokes and lasso fill

Recorded after strokes were reported disappearing in the real app (mouse, dev server). Same machine and Playwright browser builds as above. No real pen hardware.

### Strokes that vanished after being drawn

- **Cause (reproduced):** the brush could change while a stroke was still being drawn. This happened through async brush preparation, or through `[`/`]` mid-stroke. The live preview used the brush the stroke started with, but the stored op named the new one. When the tiles were next rebuilt (zoom, scroll, eviction, reload), the stroke was redrawn with the stored brush. If that brush was the eraser, the stroke vanished.
  - **Before the fix:** the stress test "changing size mid-stroke" failed with 23,273 / 23,273 / 87,567 differing pixels in Chromium / Firefox / WebKit.
- **Fix:** `BrushTool.begin()` captures brush, colour and layer; `end()` commits exactly those. Test: `brush-tool.test.ts` swaps all three mid-stroke and expects the started values.
- **Related fixes:**
  - _Late signals:_ a mouse reuses pointer id 1. A `lostpointercapture` left over from the previous stroke is ignored until the new stroke's own `gotpointercapture` arrives. Test: `router.test.ts`. A mutation check showed the test fails without the guard.
  - _Restart:_ a canvas restart waits for the previous run's final local save before loading. Test: `studio-lifecycle.test.ts`.
  - _Thumbnails:_ the preview thumbnail waits until no stroke is active. Test: E2E "thumbnail mid-stroke".

### Strokes discarded without the user asking (`a stroke was discarded` in the dev console)

Every stroke that isn't committed now reports a reason (`StrokeResult.reason` in `input/router.ts`):

| Reason                            | Source                             | Warns in development? |
| --------------------------------- | ---------------------------------- | --------------------- |
| `empty`                           | no dabs                            | yes                   |
| `pointercancel`                   | the browser or OS took the pointer | yes                   |
| `error`                           | commit refused                     | yes                   |
| `undo`, `redo`, `escape`, `pinch` | the user's own cancel              | no                    |

Causes found by a new E2E test ("everyday interruptions…"), and their fixes:

1. **Choosing the current tool cancelled the stroke** (for example `B` while drawing with the brush). Choosing the tool already in use now does nothing. Switching to _another_ tool mid-stroke keeps the stroke as drawn (`InputRouter.finish()`) instead of discarding it, and a lasso in progress is filled the same way.
2. **A lost `pointerup` joined two strokes.** If the release happened somewhere the canvas never heard about (outside the window), the router stayed in the stroke, and the next stroke was appended to it with a straight connecting line. Reproduced in Firefox. A move with no button pressed, or a new press of the same mouse or pen, now ends the open stroke where it was last seen. Test: `router.test.ts`.

3. **Brave: the browser dropped pointer capture mid-stroke** (`lost-capture`, reported from the real app with a mouse). It didn't reproduce in Brave's own browser under Playwright. Losing capture doesn't mean the stroke was cancelled (Engine design §8 lists only `pointercancel` and gestures), so the router no longer discards on it:
   - The stroke is kept, and capture is taken back once, on the next move with the button down. It is never retaken inside the `lostpointercapture` handler: doing that hung WebKit.
   - The stroke ends the normal way (pointerup, a buttonless move, or the next press).
   - The result carries `recovered: "lost-capture"` and the dev console logs a notice.
   - Tests: `router.test.ts`, plus an E2E test that releases capture mid-stroke in Chromium, Firefox, WebKit and Brave (stroke committed; live ≡ rebuild).

The E2E tests pass in all three browsers with no discards. The stroke and workspace suites also pass in Brave (temporary local config, since removed). The "everyday interruptions" test covers:

- a click (dot);
- release over the side panel and outside the window;
- drags across the options bar;
- drawing right after the brush, zoom and layer menus;
- drawing with the colour popover open;
- `[` `]` `X` `B` mid-stroke, window blur, and a tool switch mid-stroke.

Only Escape produces a discard, named `escape`. The documented cancels are unchanged: `pointercancel`, and a second touch starting a pinch.

### Lasso fill

- A filled-polygon `shape` op (schema v1; no format change), rasterized on the CPU with non-zero winding and 4×4 supersampling (`render/polygon.ts`). The GPU renderer uploads that result per tile, and the CPU reference folds it in the same way.
- **Live ≡ replay ≡ reference:**
  - In all three browsers, with a concave, self-intersecting, sub-pixel star across tile borders, plus an eraser stroke over it: 0 bad pixels.
  - In the workspace (Chromium): fill, then undo (one step), redo, erase through the fill, reload. The pixels and the live-vs-rebuild comparison (0 bad) hold after the reload.
- Unit tests: exact square, 16-level edges, triangle and L-shape area, bow tie, tiling seams, and ops too small to fill.

### Final results (this review)

| Suite                                                             | Result                                                    |
| ----------------------------------------------------------------- | --------------------------------------------------------- |
| Engine unit tests (Vitest)                                        | 175 passed                                                |
| Web unit tests (Vitest)                                           | 197 passed                                                |
| Playwright, Chromium                                              | 71 passed (one run had 1 intermittent failure, see below) |
| Playwright, Firefox                                               | 40 passed, 1 skipped (CDP pen input is Chromium-only)     |
| Playwright, WebKit                                                | 40 passed, 1 skipped (same)                               |
| Playwright, Brave (stroke, workspace, engine-draw suites)         | 25 passed                                                 |
| `npm run check` (typecheck, lint, format, tests), `npm run build` | pass                                                      |

- No pixel tolerance or threshold was changed. The reference limit stays ≤ 0.1% of pixels differing by more than 2/255, and live ≡ replay stays exact.
- **Intermittent failure:** once, the 360 px layout check measured the settings page at 373 px wide (horizontal overflow). It passed in 20 repeats afterwards, and the settings page wasn't changed here. Open.
- **Limits:**
  - Real pen hardware and recorded pen traces are still not verified.
  - Timings are headless runs on this machine, not T2.
  - The workspace E2E (UI) runs in Chromium only; Firefox and WebKit run the engine and stress suites.
  - Drawing together (realtime) is not built.
  - Artwork is saved only in this browser ("Saved on this device").
