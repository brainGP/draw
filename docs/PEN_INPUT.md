# Pen input and response

The input path uses runtime Pointer Events and observed values, not a Wacom model or user-agent allowlist. Pressure is never inferred from mouse/touch input. Unsupported pen pressure uses the existing constant/velocity brush fallback; this is not reported as real pen pressure. Tilt/twist are recorded only when observed. Coalesced events are consumed when available, otherwise ordinary pointer moves are used. Predicted ink remains transient and never enters stored samples.

## Detail and startup fixes

- The first non-binary pressure reading starts the stroke immediately, without waiting for 16 samples. Recorded input still comes from the device.
- Pressure observation continues after the initial 16-sample binary fallback. Late real readings upgrade capability for subsequent strokes; an active stroke is never restarted or retroactively assigned invented channels.
- A same-timestamp, same-position reading with changed pressure/tilt/twist is not an exact duplicate. The filter retains it, including with stabilization enabled: channel-only changes use the existing stabilized position and do not pull the string forward. Moving input is still spatially resampled. Malformed non-finite tilt/twist readings are rejected in the router before prediction/classification; missing optional fields retain the existing fallback.
- Fine pressure reaches the input as provided, but the existing SMP1 format still stores pressure at 10-bit precision and coordinates at 1/8 canvas px. No format/schema migration or claim of retaining every hardware pressure level is made.

## Pen response

In the desktop smoothing popover or mobile Brush panel, choose **Light**, **Default** or **Firm**. Default preserves the preset's existing curve. Light lifts the curve for less force; Firm lowers it for more range at light pressure. The preference is local, storage-denial safe, and read after hydration.

Studio prepares a separate pen brush; BrushTool selects it only when the stroke has a pressure channel. Mouse/touch and pressure-unavailable fallback retain the original brush, including existing velocity behavior. Each stroke captures and interns its exact brush configuration, so changes mid-stroke, replay, undo/redo and other clients do not reinterpret artwork using the current device preference. No stored artwork is rewritten.

## Validation and hardware evidence

Unit tests cover delayed capability reporting, low-force startup, channel-only changes, invalid data, coalesced input, separate pointer IDs, mouse/touch fallback, pressure-curve behavior, storage denial, async preparation lifecycle and live/replay equality. Existing prediction and pen/touch navigation suites remain relevant.

`env -u REALTIME_TICKET_SECRET node apps/web/scripts/pen-input-browser-check.mjs` bundles current source in memory and runs deterministic synthetic Pointer Events and the real pen-response UI/Studio/BrushTool/Yjs path in installed Chromium, Firefox and WebKit. Every page request is intercepted locally. It does not start Next, MongoDB or Redis. Rendering is a test double; this is browser/controller evidence, not GPU or physical tablet evidence.

**Physical-device validation: NOT VERIFIED.** Do not name a tested tablet or claim all Wacom devices work until the following are recorded for each actual run:

| Required evidence | Current value |
| --- | --- |
| Wacom model and pen model | NOT VERIFIED |
| OS and version | NOT VERIFIED |
| Browser and version | NOT VERIFIED |
| Driver and version | NOT VERIFIED |
| Connection mode (USB/Bluetooth) | NOT VERIFIED |

On actual hardware: draw light dots and slow curves; vary force without moving; draw rapid flicks; test Light/Default/Firm, tilt if supported, mouse and pen+touch navigation, cancellation and release outside the canvas. Check saved/reloaded artwork and undo/redo. Record pressure/capability traces using the existing `/dev/draw` recorder and browser errors. Test both USB and Bluetooth separately when applicable. Adjust driver settings for the actual device/browser; no universal Windows Ink toggle policy is assumed.

## Local results, 2026-12-18

| Check | Result |
| --- | --- |
| Engine suite, `npm run test -w @drawtogether/engine -- --no-fs-module-cache` | 363 passed / 35 files, unchanged assertions |
| Standard engine command, module cache enabled | NOT PASS: latest run 362 passed / 1 failed, `InkPredictor` zero-allocation profiler assertion (11,208 sampled bytes) |
| Service-free client allowlist | 142 passed / 11 files |
| Typecheck, lint, formatting | Passed |
| Standard guarded Turbopack build | Passed, 39/39 static pages |
| Synthetic browser script | Chromium 160.0.8195.19, Firefox 162.0, WebKit 27.2 passed |
| Real tablet, full workspace GPU/device latency | NOT VERIFIED |

Earlier standard engine runs failed allocation profiling in different unmodified engine paths (672–7,792 sampled bytes); one fresh-cache run timed out in the unchanged pencil-hard quality fixture. The original committed engine passed 348 tests in a separate temporary baseline. Turning off Vitest's transformed-module cache yielded full passing runs, but this does not establish the cause of the standard-command failures. No assertion, timeout, performance threshold, source predictor/dab algorithm or test configuration was weakened to obtain a pass. The standard-command profiler gate remains unresolved; do not describe all validation as green or this feature as ready to commit without resolving or explicitly accepting it.

Follow-up profiling also observed varying allocations in the unchanged `InkPredictor` under native Node 26.13.1 without Vitest. V8 deoptimization tracing showed JIT/OSR transitions, but an exclusive cause was not established. Disabling Maglev diagnostically did not fix the full suite (362 passed / 1 profiler failure); no V8 flag was added to project scripts/config. Instrumented-workload warmup experiments also retained a nonzero first measurement, so no warmup-count or profiler-subtraction workaround was adopted. The installed Node 22 comparison runtime could not launch because its `libsimdjson.34.dylib` dependency is missing; no runtime/package installation or Homebrew repair was attempted. These are investigation results, not passing substitutes for the standard gate.

The old ignored Vitest module cache was preserved, not deleted, at `/private/tmp/canvastogether-pen-vitest-cache-rh8eb2_b/vitest-cache`. No production services, database commands, package changes or Git mutations were used. Root `check`/full web integration were not run because their setup starts MongoDB/Redis. F6 production budgets remain unmeasured.

References: [PointerEvent pressure](https://developer.mozilla.org/en-US/docs/Web/API/PointerEvent/pressure), [coalesced events](https://developer.mozilla.org/en-US/docs/Web/API/PointerEvent/getCoalescedEvents), [Wacom pen settings](https://101.wacom.com/userhelp/en/Pen_Pro_Full.htm). These describe platform behavior/settings, not evidence that a specific device was tested here.

## Release-review corrections, 2026-12-18

Stationary channel changes now pass through the spatial stabilizer at the existing stabilized position. This preserves pressure/tilt/twist samples without advancing the stabilized path or changing the dab algorithm. The router rejects `NaN` and infinite optional-channel readings instead of turning them into zero. Missing optional fields keep their existing fallback.

Five new regression cases failed before the corrections and passed afterward. They cover default-strength stabilization, real Router → BrushTool → DocStore rejection, committed samples, live/replay equality and undo/redo. The standard engine suite subsequently passed 368 tests across 35 files in one invocation. Service-free client tests passed 66 tests across three files. Engine/realtime typechecks, web `tsc --noEmit --incremental false`, root lint and root formatting check passed. The existing synthetic browser script passed Chromium, Firefox and WebKit after a sandbox-denied browser launch was retried with elevated execution permission. Physical hardware remains NOT VERIFIED.

The full-suite pass did not resolve profiler instability. Three predetermined focused repetitions with unchanged assertions produced:

| Repetition | Predictor | Brush sampled bytes | Command result |
| --- | --- | --- | --- |
| 1 | PASS | 15,304 | FAIL |
| 2 | FAIL: 21,352 sampled bytes | 15,984 | FAIL |
| 3 | FAIL: 3,752 sampled bytes | 15,328 | FAIL |

The standard Turbopack production build failed at local CSS-worker port binding (`EPERM`), including its elevated-permission retry. No compiler/configuration workaround was applied and no build PASS is claimed for these corrections. Full root `check` and database-backed web tests were not run. The profiler gates remain unresolved; release readiness still requires a successful standard build and resolution or explicit acceptance of the allocation-gate limitation.
