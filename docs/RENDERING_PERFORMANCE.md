# 8. Rendering Performance

Related: [Engine](DRAWING_ENGINE_DESIGN.md) · [Document format](DRAWING_DOCUMENT_FORMAT.md) · [Phase 3 plan](PHASE_3_IMPLEMENTATION_PLAN.md)

> **Status: design and targets (Phase 3 preparation).** Nothing here is measured yet. The numbers below are **targets**, and the Phase 3 perf harness will report measured values against them. A target is considered met only when it holds on the reference devices in §8.2, not on a development machine alone. M2 recorded development-machine zoom/pan timings in [perf/M2_RESULTS.md](perf/M2_RESULTS.md); they are not a sign-off.

## 8.1 Targets

| #   | Metric                                 | Target (p95 unless noted)                                          | Conditions                                                                                                     |
| --- | -------------------------------------- | ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| P1  | Input → frame submitted                | ≤ 20 ms (Chromium with `desynchronized`), ≤ 33 ms elsewhere        | Pen or mouse; measured from `event.timeStamp` to the end of the GL submit for the frame containing that sample |
| P2  | Frame time while drawing               | ≤ 16.7 ms (60 fps), p99 ≤ 25 ms                                    | 4096² canvas, 20 layers, 200-px brush, tier T2                                                                 |
| P3  | `pointermove` handler                  | ≤ 1 ms; **0 allocations** in steady state                          | Main thread                                                                                                    |
| P4  | Dab throughput                         | ≥ 50,000 dabs/s                                                    | Airbrush, 300 px, spacing 5%, T2                                                                               |
| P5  | Zoom and pan                           | 60 fps                                                             | 8192², 20 layers on T1; 4096², 10 layers on T3                                                                 |
| P6  | Commit (pointerup → op in the doc)     | ≤ 8 ms main thread; durable in IndexedDB ≤ 50 ms                   | Average stroke                                                                                                 |
| P7  | Undo latest op                         | ≤ 30 ms                                                            | Any layer                                                                                                      |
| P8  | Undo an older op                       | ≤ 150 ms                                                           | A layer with ≤ 2,000 ops                                                                                       |
| P9  | Open the document: first full viewport | ≤ 1.0 s for 1k ops; ≤ 3.0 s for 10k ops (≤ 1.5 s with checkpoints) | T2, warm cache                                                                                                 |
| P10 | Main-thread long tasks while drawing   | None over 50 ms                                                    | PerformanceObserver `longtask`                                                                                 |
| P11 | Eyedropper                             | Result within 1 frame                                              | Async readback                                                                                                 |
| P12 | Flood fill                             | ≤ 300 ms for 4096²; the UI never blocks                            | Raster worker, T2                                                                                              |
| P13 | GPU memory                             | Within the tier budget (§8.4); 0 context losses in a 30-min soak   | T3                                                                                                             |
| P14 | Engine bundle                          | ≤ 150 KB gzip, loaded only on `/canvas/*`                          | Production build                                                                                               |
| P15 | Thumbnail generation                   | ≤ 30 ms main-thread time; encoded off the main thread              | 512 px                                                                                                         |

## 8.2 Reference devices and tiers

| Tier | Class                          | Reference device for sign-off                                                         | GPU tile budget         | CPU tile and keyframe budget |
| ---- | ------------------------------ | ------------------------------------------------------------------------------------- | ----------------------- | ---------------------------- |
| T1   | Desktop / Apple-silicon laptop | MacBook Air M1, Chrome and Safari                                                     | 768 MiB (≈ 3,000 tiles) | 1 GiB                        |
| T2   | Integrated-GPU laptop          | Windows laptop with Intel Iris Xe, Chrome and Edge                                    | 512 MiB (≈ 2,000 tiles) | 768 MiB                      |
| T3   | Tablet                         | iPad (A13 or later) with Apple Pencil, Safari; Galaxy Tab S-series with S Pen, Chrome | 256 MiB (≈ 1,000 tiles) | 256 MiB                      |
| T4   | Phone                          | iPhone 12-class, Safari; Pixel 6-class, Chrome                                        | 160 MiB (≈ 640 tiles)   | 160 MiB                      |

**Tier detection** is a heuristic, refined at runtime:

- The starting tier comes from pointer and hover media queries, screen size, `MAX_TEXTURE_SIZE`, and, **where available (Chromium only)**, `navigator.userAgentData.mobile` and `navigator.deviceMemory`. Without them the heuristic is conservative.
- The tier is **lowered** after any context loss or sustained eviction thrash. It's never raised automatically.
- The user can override it in settings ("Performance: Auto / High / Balanced / Low memory").

## 8.3 GPU frame pipeline and techniques

```mermaid
flowchart LR
  subgraph Frame["One frame (only if dirty)"]
    I[drain sample queue] --> D[dabs → stroke buffer tiles<br/>instanced, ≤ 8192/draw]
    D --> C1[BELOW cache quad]
    C1 --> C2[active layer tiles<br/>+ stroke buffer composite]
    C2 --> C3[ABOVE cache quad]
    C3 --> O[overlays]
    O --> P[present]
  end
```

| Technique                                                                      | Effect                                                              |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------- |
| **Dirty-only rendering.** The rAF loop idles when nothing changed.             | 0% GPU when idle, which saves battery on tablets                    |
| **Below/above caches**                                                         | The cost of a frame while drawing is independent of the layer count |
| **Atlas pages** (`TEXTURE_2D_ARRAY`, 64 tiles each) + **instanced tile draws** | One draw call per layer per page instead of one per tile            |
| **Viewport culling** (camera-space AABB vs tile grid)                          | Only visible tiles are drawn or decoded                             |
| **Lazy mip levels** for dirty tiles                                            | Smooth and cheap zoomed-out views of large canvases                 |
| **Persistent instance ring buffer** (orphan + `bufferSubData`)                 | No per-frame GPU allocation                                         |
| **GL state cache** (program, VAO, blend, FBO, bindings)                        | Avoids redundant WebGL calls, which carry a high per-call overhead  |
| **Async readback**: PBO + `fenceSync` + `clientWaitSync(0)` polling            | The eyedropper, eviction and thumbnails never stall the pipeline    |
| **Object pools and typed arrays** on the input path                            | Meets P3's zero-allocation requirement                              |
| **Chunked replay** (≤ 6 ms per frame, viewport tiles first)                    | Documents open progressively, with no long tasks                    |
| **Raster workers** for fill, encode, decode and hashing                        | Keeps P10                                                           |
| **Predicted tail overlay** (where `getPredictedEvents` exists)                 | Lower perceived latency, never committed                            |
| **`desynchronized: true`** (Chromium)                                          | Bypasses compositor queuing: about −1 frame of latency              |

**Workers and OffscreenCanvas: the decision.** The renderer is written to run either in a worker or on the main thread, behind a `RenderHost` interface.

- Phase 3 starts on the main thread (M1–M4), the simplest path to correctness.
- M6 adds the worker host and compares P1, P2 and P10 on T2 and T3.
- The worker host is enabled per browser **only where it measurably wins** and where the worker itself confirms WebGL2 support. Safari's worker WebGL history is uneven: 16.4 was 2D-only, and 17.x depends on the OS.
- `SharedArrayBuffer` is not used, because cross-origin isolation conflicts with third-party avatar images.

## 8.4 Memory model and budgets

| Object                                            | Size                                                                                                               |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| One RGBA8 tile (256²)                             | 256 KiB (≈ 341 KiB with its mip chain; M2 tile budgets count that, so T1 2,303 / T2 1,535 / T3 767 / T4 479 tiles) |
| One RGBA16F stroke-buffer tile                    | 512 KiB                                                                                                            |
| Fully painted 4096² layer                         | 256 tiles = **64 MiB**                                                                                             |
| Fully painted 8192² layer                         | 1,024 tiles = **256 MiB**                                                                                          |
| Viewport caches: 3 × (2560×1600 device px, RGBA8) | ≈ 47 MiB                                                                                                           |
| Viewport caches at 3840×2160                      | ≈ 95 MiB (the backing store is capped at 4096² device px)                                                          |

**Implications:**

- A 64-layer 8192² document fully resident would need 16 GiB. That's impossible anywhere, so **residency is managed, not assumed**.
- Real artwork is sparse: typical layers cover 20–50% of the canvas, and empty tiles cost nothing.
- **Residency priority:** (1) the active layer's visible tiles; (2) other visible tiles of visible layers; (3) tiles near the viewport; (4) everything else. Least-recently-used tiles in the lowest class are evicted first: async readback, compress in a worker, keep in CPU memory.
- When the CPU budget is also exceeded, the coldest tiles are **dropped**. They're rebuilt from keyframes or replay when needed. That's correct but slower, so the perf HUD counts it.
- **Below and above caches mean non-active layers don't have to be resident** to be displayed while you draw. They're needed only when the caches are rebuilt (camera or stack changes), when they're streamed in.

**User-facing guidance (no silent failure):**

| Situation                                    | Behavior                                                                                                            |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Opening an 8192² canvas on T3/T4             | Banner: "This canvas is large for this device. Drawing may be slower." Editing stays allowed.                       |
| Layer count above 24 on T4 or 40 on T3       | A warning when adding a layer (the hard limit stays 64)                                                             |
| Repeated context losses (2 within 5 minutes) | Drop to the next lower tier, then show "Switched to low-memory mode"                                                |
| IndexedDB quota close to full                | Call `navigator.storage.persist()` and show "Storage almost full" with a link to clear other canvases' local copies |

## 8.5 Large canvases and high resolution

- The tile size is fixed at 256 px. It balances draw-call count, upload granularity and memory waste at sparse edges. 512 would waste up to four times as much at stroke edges; 128 would quadruple the draws.
- `MAX_TEXTURE_SIZE` (WebGL2 guarantees only 2048) never limits canvas size, because no texture exceeds a tile, an atlas page or the capped viewport.
- **Zoomed out (≤ 25%):** sample mip level 2 or deeper. Atlas pages hold mips, generated lazily and only for dirty tiles.
- **Zoomed in (≥ 400%):** nearest sampling shows real pixels, and the pixel grid overlay appears at ≥ 800%.
- **HiDPI:** the backing store is the real device-pixel size, from `devicePixelContentBoxSize` where available, else rounded `contentRect × DPR`. On huge displays the effective DPR is reduced to stay under 4096² device px; strokes are unaffected because they're stored in canvas px.
- **Exports above the screen size** (Phase 6) render in strips through the same renderer (§4.12 of the engine doc).

## 8.6 Determinism and golden tests

- **CPU-side determinism is exact:** dab arrays are bit-identical across runs and clients, because they come from integer-quantized samples, seeded jitter and fixed-precision math.
- GPU rasterization may differ by about 1/255 per channel between vendors. Rules that keep this harmless:
  1. Ops whose replay could _amplify_ GPU differences carry baked blobs: text, fills, transforms and merges.
  2. Strokes and shapes replay through the same shaders everywhere; differences stay within ±1–2 LSB and don't accumulate visibly.
  3. Checkpoint tiles (Phase 6+) become the shared base, which resets any drift.
- **Golden tests** use a per-channel tolerance of 2/255 with at most 0.1% of pixels differing, rendered in headless Chromium (SwiftShader/ANGLE). Goldens are regenerated only with explicit review. Their purpose is regression detection, not cross-GPU equality.

## 8.7 Measurement

- **Perf HUD** (dev builds, `?perf=1`): frame time histogram, dabs per frame, draw calls, resident tiles and bytes per class, evictions and rebuilds, input-to-submit latency, long tasks.
- **Perf harness** (`apps/web/app/(dev)/perf`, excluded from production by an env flag):
  - It replays **recorded input traces**, real pen captures stored as SMP1 plus timing, straight into the stroke pipeline API. Synthetic `PointerEvent`s can't reproduce coalesced events.
  - It loads generated documents of 1k, 10k and 50k ops.
  - It outputs JSON results for comparison.
- **GPU timing:** `EXT_disjoint_timer_query_webgl2` when exposed, which is often disabled for security. Otherwise frame time minus CPU time is used as an estimate.
- **Honest limits:**
  - Input latency is measured to _frame submission_, not to photons. Optional manual checks can use a 240-fps camera.
  - Headless CI uses SwiftShader, which isn't representative. **CI gates only CPU-side benchmarks** (codec, dab generation, flood fill, replay planning), with a 20% regression threshold.
  - GPU targets are signed off on the §8.2 reference devices, and results are recorded in `docs/perf/`.

## 8.8 Undo and history cost

| Path                      | Cost                                                              | When                                                                     |
| ------------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Pre-image restore         | O(tiles touched), with no replay                                  | Undoing your latest op (or a recent op whose tiles nobody touched since) |
| Keyframe + partial replay | O(ops after the keyframe on the affected tiles) ≤ 32 ops per tile | Undoing older ops, or concurrent remote ops landing earlier in order     |
| Full replay               | O(ops on the affected tiles)                                      | Cold load, or after a CPU cache drop                                     |

Budgets: pre-images cover the last 50 local ops or 256 MiB (tier-scaled). Keyframes use at most 25% of the CPU tile budget.

## 8.9 Snapshot and recovery strategy

| Layer of protection               | Volatile?       | Protects against                                | Phase |
| --------------------------------- | --------------- | ----------------------------------------------- | ----- |
| GPU tiles, caches, pre-images     | Yes             | Nothing (they're caches)                        | 3     |
| CPU evicted tiles and keyframes   | Yes             | Context loss (faster restore)                   | 3     |
| **IndexedDB document + blobs**    | No (per device) | Tab crash, reload, browser crash, going offline | **3** |
| Server `canvasdocs` (zstd)        | No              | Device loss; opening on another device          | 6     |
| Version snapshots (15 min, named) | No              | User mistakes, bad merges                       | 6     |
| Checkpoint tiles (compaction)     | No              | Slow loads of long histories                    | 6+    |
| Atlas backups                     | No              | Infrastructure failure                          | 10    |

| Failure                                    | Expected outcome                                                                                                                |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| Tab crash mid-stroke                       | The stroke in progress is lost; all committed ops are kept                                                                      |
| `webglcontextlost`                         | The canvas pauses with "Restoring canvas…" and is rebuilt; no data loss                                                         |
| IndexedDB unavailable (some private modes) | A banner says the canvas isn't saved locally. Phase 3 then keeps the document in memory only and warns before leaving the page. |
| Quota exceeded                             | Commit still succeeds in memory, the save status shows **Error**, and an export option is offered (Phase 6)                     |
| Corrupt or unknown op                      | Quarantined: not rendered, preserved, reported (format §9)                                                                      |
| Server crash (Phase 6)                     | The client keeps the local state, and the provider resyncs on reconnect                                                         |

## 8.10 Known performance risks

| Risk                                                                               | Mitigation                                                                                      |
| ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| iOS Safari kills tabs under memory pressure without warning                        | Conservative T3/T4 budgets, early eviction, soak tests on a real iPad                           |
| Low-end Android GPU drivers (precision, float targets)                             | Runtime capability checks, RGBA8 + dither fallback, golden tests with mediump/highp checks      |
| Long histories make opening slow before compaction exists (Phases 3–5)             | Chunked replay with the viewport first, a progress indicator, P9 tracked; compaction in Phase 6 |
| `getCoalescedEvents` missing or buggy (older Safari, the iOS 18.2 `pointerId` bug) | Feature detection; trust the parent event's `pointerId`                                         |
| The worker host is slower on some browsers                                         | Measured per browser in M6; the main-thread host remains                                        |

## 8.11 Phones while drawing together (2026-12-13)

**Problem:** drawing together froze on phones while computers were fine. Measured on an emulated phone (390×844 CSS px, DPR 3, touch, CPU slowed 4×, headless Chromium) in a 4-person room, two friends drawing:

| Mode, phase | Before: blocked time / worst task | After |
| --- | --- | --- |
| Together, watching | 3.1 s / 562 ms, frames p50 33 ms | 2.0 s / 488 ms, frames p50 17 ms |
| Together, drawing yourself | 4.5 s / 732 ms, ~17 fps | 1.4 s / 551 ms, ~43 fps |
| Side by side, drawing yourself | 3.5 s / 305 ms | 0.4 s / 202 ms |

What remains in the long tasks is all `GLES2::ReadPixels` in the compositor: headless Chromium has no GPU and reads every canvas frame back in software. Real phones composite on the GPU and don't pay that; no JavaScript work is left in those tasks.

**Causes and fixes:**

1. **A friend's stroke replayed everything under it.** A remote stroke invalidated every tile it touched, and each tile then replayed all of its strokes, so the cost grew with the drawing. Now, when the change is only new strokes at the end of a layer (the usual case when drawing together), the renderer draws just those strokes onto the tiles already built (`mergeAppendedStrokes`, counted in `stats().tilesAppended`). Tiles merge sources in order, so the result is identical; the Together e2e test checks `liveVsRebuild()` gives 0 different pixels. Anything else (undo of an older stroke, reordering, fills) still takes the full path.
2. **3× pixel density.** Touch devices render the canvas at 2× at most (`lib/drawing/pixel-ratio.ts`, `observeViewport(…, maxDpr)`): 2.25× fewer pixels per frame, hard to see at arm's length. Computers keep full resolution.
3. **The live overlay redrew a full-screen 3× canvas every frame.** On touch devices it now draws at 1.5× and at most ~30 times a second; received points play back at the pace they were drawn (`RemoteLiveLayer`).
4. **Friends' canvases on the side-by-side surface** are separate WebGL canvases shown small and scaled: they render at 1× (`Studio` `maxDpr`). The bigger "watch live" panel keeps full resolution.
5. **WebGL context limit.** Browsers keep only so many WebGL contexts alive (about 8 on Android Chrome, 16 on desktop Chrome and iOS Safari) and drop the oldest past that, usually the person's own canvas. A side-by-side room can show 15 live previews. Small previews take a slot from a pool (`lib/drawing/gl-budget.ts`: 5 on touch devices, 12 on computers); a preview without a slot shows the canvas's last saved thumbnail until a slot frees. Off-screen previews already release theirs. The page's live renderer count is `__dtStudio.glContexts()` in e2e.

**Considered and not done:** a separate frame rate for your own stroke (it already runs at full rate: the throttled overlay only draws friends' strokes); user-agent checks for touch laptops (`pointer: coarse` already leaves them at full resolution); a minimum stroke width on previews (previews would no longer match the drawing); periodic tile snapshots for undo (undo already rebuilds only the tiles the stroke touched, and snapshots would spend the GPU memory phones are short of).
