# Phase 3 · M0 spike results

Recorded 2026-12-12 on the development machine (Apple M2 MacBook, macOS 27.0.1, Chromium from Playwright 1.66).
**These are capability facts, not performance numbers.** No frame-time or latency figure in this file has been measured; all performance targets in [RENDERING_PERFORMANCE.md](../RENDERING_PERFORMANCE.md) remain **unverified** until M2/M3 measure them on real devices.

How to reproduce: `npm run build && npx playwright test e2e/engine-probe.spec.ts` (headless) or add `--headed -g "prints the capability"` for the real GPU. In `next dev`, open `/dev/caps`. In a production build the page returns 404 unless the server runs with `DRAWTOGETHER_DEV_PAGES=1`.

## 1. Spike outcomes

| Spike (plan §4–§5) | Result |
|---|---|
| Engine workspace `@drawtogether/engine` | Works. npm workspace with TS source; `transpilePackages: ['@drawtogether/engine']` in `next.config.ts`. Typecheck, lint and Vitest run per workspace and from the root `npm run check`. |
| Turbopack worker bundling | **Works in `next dev` and `next build`/`next start`.** `new Worker(new URL('./probe.worker.ts', import.meta.url), { type: 'module' })` inside the package is bundled as a module worker; the worker imports other engine modules (caps, render/probe) and they are bundled into it. Same-origin only, no `blob:` workers (F14). |
| WebGL2 in Playwright headless | **Works in Chromium with no extra flags**: headless Chromium uses ANGLE → Vulkan → SwiftShader. Readback of a clear color and a shader fill passes with the 2/255 tolerance. |
| WebGL2 in headless Firefox and WebKit | **Not checked.** The Playwright 1.66 Firefox and WebKit builds aren't installed on this machine (only older builds are cached). Installing them is a ~200 MB browser download, which awaits approval. |
| Shader string pipeline | Works. `.vert`/`.frag` files in `src/render/shaders/` are inlined into `index.generated.ts` by `scripts/build-shaders.mjs` (no loader, no new dependency). The script validates `#version 300 es` and fragment precision; `typecheck` fails if the generated file is stale. Chosen over Turbopack's `type: 'text'` rule because the same module must also load in Vitest, tsc and any future non-Turbopack tool. |
| Capability probe page | `/dev/caps` (developer page, not linked). Shows WebGL2 support, readbacks, limits, worker results and input APIs, and exposes the full JSON report. Pen pressure/tilt/twist/hover always read “unknown” until a real pen is observed (M3). |

## 2. Capability reports

| Field | Dev machine (headed Chromium, real GPU) | Headless Chromium (CI-like) |
|---|---|---|
| Renderer | ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version) | ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (LLVM 10.0.0)), SwiftShader driver) |
| WebGL2 | yes | yes |
| `MAX_TEXTURE_SIZE` / renderbuffer | 16384 / 16384 | 8192 / 8192 |
| `MAX_ARRAY_TEXTURE_LAYERS` | 2048 | 2048 |
| `MAX_SAMPLES` | 4 | 4 |
| Fragment `highp` | yes (23 bits) | yes (23 bits) |
| RGBA16F render target (framebuffer-complete test) | yes, via `EXT_color_buffer_float` | yes, via `EXT_color_buffer_float` |
| 32-bit float blend | yes | yes |
| GPU timer queries | yes | no |
| `desynchronized` honoured | no | no |
| Module worker loads | yes | yes |
| WebGL2 on OffscreenCanvas **inside the worker** | yes (readback [51, 102, 153, 255]) | yes (readback [51, 102, 153, 255]) |

Dev-machine extensions (37): `EXT_clip_control`, `EXT_color_buffer_float`, `EXT_color_buffer_half_float`, `EXT_conservative_depth`, `EXT_depth_clamp`, `EXT_disjoint_timer_query_webgl2`, `EXT_float_blend`, `EXT_polygon_offset_clamp`, `EXT_render_snorm`, `EXT_texture_compression_bptc`, `EXT_texture_compression_rgtc`, `EXT_texture_filter_anisotropic`, `EXT_texture_mirror_clamp_to_edge`, `EXT_texture_norm16`, `KHR_parallel_shader_compile`, `NV_shader_noperspective_interpolation`, `OES_draw_buffers_indexed`, `OES_sample_variables`, `OES_shader_multisample_interpolation`, `OES_texture_float_linear`, `WEBGL_blend_func_extended`, `WEBGL_clip_cull_distance`, `WEBGL_compressed_texture_astc`, `WEBGL_compressed_texture_etc`, `WEBGL_compressed_texture_etc1`, `WEBGL_compressed_texture_pvrtc`, `WEBGL_compressed_texture_s3tc`, `WEBGL_compressed_texture_s3tc_srgb`, `WEBGL_debug_renderer_info`, `WEBGL_debug_shaders`, `WEBGL_lose_context`, `WEBGL_multi_draw`, `WEBGL_polygon_mode`, `WEBGL_provoking_vertex`, `WEBGL_render_shared_exponent`, `WEBGL_shader_pixel_local_storage`, `WEBGL_stencil_texturing`.

## 3. Findings from M0

- **Exact readback equality is not portable.** SwiftShader stored 0.3 as 76, not 77 (76.5 is a rounding boundary). Readback checks use the documented 2/255 per-channel tolerance (`pixelsMatch`, `READBACK_TOLERANCE`), and probe colors are exact multiples of 1/255.
- **`desynchronized: true` was not honoured** by Chromium on macOS, on either the real GPU or SwiftShader. The low-latency path can't be assumed; M3 measures input-to-ink latency without it.
- **The dev machine is tier T1/T2-class hardware**, with 16384-pixel textures and half-float targets, so it can't stand in for T3/T4 (phones, older iPads). Those still need real devices (M6/M8).
- **Headless CI renders through SwiftShader**: correct pixels, unrepresentative speed. This confirms the existing plan that CI gates only CPU-side benchmarks.
- **Turbopack also emits the worker's TypeScript source as a static asset** (`/_next/static/media/probe.worker.<hash>.ts`), referenced from the server-side chunk. The browser loads the bundled worker, not that file. The file is public engine source with no secrets, so this is harmless, but it's noted in case it matters for the Phase 9 CSP review. Re-check when real workers land (M6).
