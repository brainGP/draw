# Phase 3 · M1 results

Recorded 2026-12-12 on the development machine (Apple M2, macOS 27.0.1). **No performance claims:** these are correctness checks and byte sizes. Frame times, latency and IndexedDB write times on real devices remain unverified until M2/M3 and the device matrix.

## 1. Sample codec sizes (SMP1)

Deterministic **synthetic** 120 Hz traces (2–10 px between samples, smooth pressure with noise, slow tilt drift), 200 samples. The tests fail if a codec change exceeds the documented estimate.

| Stroke                           | SMP1    | Same data as JSON | Doc estimate |
| -------------------------------- | ------- | ----------------- | ------------ |
| Mouse, no time                   | 437 B   | 9,366 B           | ≈ 0.5 KB     |
| Pen with pressure                | 631 B   | 15,467 B          | ≈ 0.9 KB     |
| Pen with pressure, tilt and time | 1,230 B | 24,518 B          | ≈ 1.4 KB     |

Recorded real-device traces replace the synthetic ones in M3.

## 2. Browsers (Playwright-managed builds, headless)

| Browser build                  | WebGL2 + probe frame | Worker WebGL2 | Local document persists and reload restores it | Blobs persist |
| ------------------------------ | -------------------- | ------------- | ---------------------------------------------- | ------------- |
| Chromium (Playwright 1.66)     | ✅ (SwiftShader)     | ✅            | ✅                                             | ✅            |
| Firefox 162.0 (`firefox-1586`) | ✅                   | ✅            | ✅                                             | ✅            |
| WebKit 27.2 (`webkit-2405`)    | ✅                   | ✅            | ✅                                             | ✅            |

Firefox and WebKit were installed in M1 with `npx playwright install firefox webkit`, using the existing Playwright 1.66.0. No Playwright upgrade and no system browsers.

**These are Playwright's engine builds, not the shipping Chrome, Firefox and Safari apps**, and not iPad or Android. The Phase 3 definition of done still requires checks on those (M6/M8).

Headless capability notes:

- **Firefox** reports a generalized GPU string ("ANGLE (Apple, ANGLE Metal Renderer: Apple M1), or similar") on this M2, for privacy. Its `MAX_TEXTURE_SIZE` is 8192, and timer queries are unavailable.
- **WebKit** reports "Apple GPU" with `MAX_TEXTURE_SIZE` 16384, and no timer queries.
- **Device-tier detection must not rely on the renderer string**, only on measured limits.
- `desynchronized` is not honoured in any of the three.

## 3. Exit criteria evidence

| Criterion                       | Evidence                                                                                                                                                       |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Codec round-trip and size tests | `packages/engine/test/smp1.test.ts` (round trip per channel set, stable re-encoding, edge values, corruption, sizes)                                           |
| One op = one undo step          | `packages/engine/test/store.test.ts` ("each committed op is exactly one undo step…", back-to-back commits, multi-change transaction); also in the browser spec |
| Reload restores the doc         | `apps/web/e2e/engine-doc.spec.ts` on Chromium, Firefox and WebKit (real IndexedDB); `store.test.ts` (encoded-state reload)                                     |
| Unknown-op preservation         | `store.test.ts` ("records from a newer client survive local edits, undo, and an encode/decode round trip untouched")                                           |
