# M4 results: brushes, eraser, eyedropper, undo/redo tiers

Date: 2026-12-12. Machine: Apple M1 laptop (macOS). Browsers: Playwright Chromium (SwiftShader software GL, the default in headless runs), Firefox (ANGLE Metal) and WebKit (Apple GPU). **No T2 reference device and no pen hardware were available**; see "Not verified".

## What shipped

- **Eraser** as a merge blend (`ZERO, ONE_MINUS_SRC_ALPHA`), in the GPU renderer and the CPU reference compositor.
- **Six presets** in `packages/engine/src/brush/presets.ts`: Pencil, Ink pen, Marker, Soft airbrush, Soft eraser, Eraser. Each has a golden dab hash (`test/stroke.test.ts`); the earlier goldens are unchanged.
- **Layer blend modes** normal, multiply, screen and add (`SUPPORTED_LAYER_BLENDS`). The document format allows more modes (overlay, darken, lighten); those are not offered in the UI and render as normal.
- **Exact live preview with layer opacity and blend:** while drawing, the active layer is composed in an isolated target (layer + live stroke at full opacity) and then blended once, so the preview equals the committed result.
- **Eyedropper** (`Renderer.pickColor`) reads the composited frame; it agrees with the CPU reference within 2/255.
- **Undo/redo tiers:** the renderer diffs each layer's op list and invalidates only the tiles touched by added or removed strokes (full rebuild above 256 changed ops).
- **M2 livelock fixed:** below/above caches now build progressively across frames (`CacheBuild`), so a scene whose caches don't fit the tile budget in one frame still converges to idle.

## Measurements (`e2e/engine-m4.spec.ts`)

| Browser (GPU)                    | Undo latest | Redo latest | Undo, 2,000 spread ops | Redo, 2,000 | Stacked 4,000 (recorded only) | Fit-zoom settle (4096², 20 layers) | Evictions |
| -------------------------------- | ----------- | ----------- | ---------------------- | ----------- | ----------------------------- | ---------------------------------- | --------- |
| Chromium (SwiftShader, software) | 9.6 ms      | 11 ms       | 222 ms                 | 9.5 ms      | 1,530 ms                      | ~2.0 s                             | 1,077     |
| Firefox (Metal)                  | 8 ms        | 13 ms       | 72 ms                  | 8 ms        | 248 ms                        | ~2.2 s                             | 1,077     |
| WebKit (Apple GPU)               | 5 ms        | 14 ms       | 106 ms                 | 4 ms        | 306 ms                        | ~2.8 s                             | 1,189     |

- Exit targets (undo latest ≤ 30 ms; undo an older op with 2k ops ≤ 150 ms) are **met on both hardware-GL browsers**. Software GL misses the 150 ms target (222 ms), so the test asserts it only on hardware GL.
- "Stacked" means 4,000 strokes over the same tiles: every touched tile is replayed through all of them. It is recorded, not asserted; it is the worst case for tiered invalidation and a candidate for per-tile snapshots later.
- Before M4 the fit-zoom scene never reached idle (livelock). It now settles in all three browsers, and the settled frame equals a full rebuild bit for bit (`liveVsReplay`).

## Checks

- Eraser: live ≡ replay, and replay ≡ CPU reference (0 bad pixels) in all three browsers.
- Blend modes with the top or bottom layer active: live ≡ replay ≡ reference.
- P3 zero-allocation test still passes. A boxed-double return in the pressure LUT sampler showed up as 9.6 KB per stroke after an unrelated change; the sampler is now inlined.

## Not verified

- Texture tips and grain are still pending (`brushSupported` reports them).
- Real pen pressure and the T2 60 fps sign-off (see M2/M3 results).
