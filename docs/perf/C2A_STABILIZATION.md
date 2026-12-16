# C1/C2/C2-A local stabilization — 2026-12-17

This records local evidence, not a deployment approval, production readiness claim or scale sign-off. C3 and Paddle implementation are not included. Both plans remain limited to 64 live layers; valid existing canvases above that accept non-increasing changes. Malformed/unsupported content remains read-only for separately approved recovery.

## Protected baseline and scope

Started on `main`, HEAD `4a6e6a692b8f69ecaed3869c150d3fdb68f7cac1`, with 32 modified tracked files, 14 untracked files and nothing staged. All 514 Git-visible files were fingerprinted and copied outside the repository before editing. Existing C1 entitlement/quota work, C2 write-boundary work and C2-A validation/recovery/history-preservation work were retained. No reset, checkout, stash, clean, dependency installation, environment-file edit or production access was used.

Stabilization adds a narrowly targeted renderer fix, canonical server Yjs resolution, regression tests, local harness isolation and resource measurements. The README's older Phase 1–2 overview is historical; source and this dated validation record take precedence for this scope. F3/F4/F5/F7 and payment implementation are not declared complete by this record.

## Undo correctness and performance

The concurrent map-field regression uses two replicas with deterministic client IDs, conflicting `visible` writes and local undo. It checks that a required field survives, the inspector accepts the document, peers converge, and an uncontested property edit still undoes correctly. The store's documented Yjs `deleteFilter` prevents deletion of a required field when restoration was declined because of a concurrent map version. Operation-array deletion/restoration, layer soft deletion/restoration and preservation of remote operations have separate functional tests.

`timeUndo()` measures from before synchronous store undo to the renderer's complete idle frame. It includes synchronous Yjs/observer work, rendering and browser scheduling; it is not a pure Yjs CPU benchmark. Added diagnostics split synchronous time, settling time and renderer frame CPU without changing either timing assertion or the measured endpoints.

Before stabilization, the reported latest-undo failure was 42 ms, with isolated repetitions of 33/30/26 ms. A fresh five-run profile measured 9/43/11/23/32 ms: synchronous undo was 0–1 ms, and every latest undo required two frames. Inspection found that the renderer drew old pixels even after all replacements were ready, swapped the tiles and requested another frame.

The renderer now presents the completed replacements in that same frame when no batch of the layer has already been drawn. Partial rebuilds retain all old pixels. If a batch was already presented, the previous next-frame fallback remains, avoiding incorrect alpha overdraw. Three tests exercise those distinct branches with the real batch/swap method and residency bookkeeping; browser pixel/replay tests cover actual GPU output.

First post-fix latest-undo repetitions were 1/8/2/9/12 ms, all one frame. That run also recorded a **159 ms 2,000-op undo outlier**, failing the unchanged 150 ms assertion; it is retained here, not omitted as a slow run. A subsequent controlled five-run profile passed both unchanged assertions: latest 27/20/12/4/6 ms, older undo 111/105/112/124/115 ms. Latest synchronous work was 0–2 ms, one rendered frame of 1–2 ms; the older undo used two frames with roughly 96–106 ms combined renderer CPU. Finite local repetitions do not guarantee timing under every device/load condition. The 30 ms and 150 ms assertions remain in `e2e/engine-m4.spec.ts`, including its pre-existing software-GL distinction.

## Canonical Yjs runtime

`npm ls yjs y-indexeddb` found one physical Yjs 13.6.33 dependency. Nevertheless, the production output embedded Yjs separately in route and SSR chunks; warning stack traces identified a second SSR evaluation in the same process. This is a bundling problem, not a dependency-version conflict.

`serverExternalPackages: ["yjs"]` uses Next's documented external resolution. In this installed Next version, generated route/SSR stubs dynamically import one `yjs-46c2755bbda2bf05` alias, a symlink to the root package. Native ESM resolution gives them the same canonical `node_modules/yjs/dist/yjs.mjs` module. Direct runtime checks confirmed `Doc`, `Map` and `Array` constructor identity between that generated alias and the app import. A temporary loader hook also checks that running server imports resolve to only one Yjs URL. Browser contexts have their own appropriate runtime; there is no cross-process constructor-identity requirement.

Builds after the fix emitted no duplicate-import warning. Unit tests cover the configuration and app/engine constructor identity. Browser/API validation exercises the compiled runtime. No warning filtering was added.

The final complete browser run passed 215 tests with three explicit skips (14.9 minutes); optional local WebSocket E2E then passed separately. The remaining two platform skips are the Chromium-only DevTools pen test on Firefox/WebKit. Final full-suite latest/older undo measurements were Firefox 4/79 ms and WebKit 3/106 ms, with replay equality passing. There were zero duplicate-import warnings in the complete or optional runtime logs; both logged the single canonical server Yjs URL.

Two additional in-memory mutation checks, without editing repository sources, verified regression sensitivity: disabling the field filter made the concurrent-undo test fail because `visible` became `undefined`; disabling same-frame presentation made the swap test fail with `complete: false, retry: true`. These were expected failing mutation runs, not passing application tests. The normal focused engine suite was rerun afterward: all 66 tests passed.

## Persistence, recovery and local test isolation

Web integration tests launch an actual local `mongod` using `mongodb-memory-server`, WiredTiger and a replica set. This is not an in-process database fake: MongoDB performs transaction commits, write conflicts, retries and rollback. The tests never use Atlas. Coverage includes competing layer additions, concurrent drawing/additions, dependency resolution, grandfathering, malformed-state rejection without persistence, interrupted transaction retry, compaction rollback, append/archive serialization and byte/row-ID preservation for uncertain history.

A new persistence regression delivers the same update twice: the resulting document contains one operation, while both append rows remain. This is Yjs state idempotence, **not** an exactly-once storage guarantee. Queue/retry history can grow.

A new real Chromium/IndexedDB test rejects a save after artwork was committed locally. It checks the local operation, stored IndexedDB updates, unsent marker, read-only barrier and reload recovery, with no blank/replacement POST. Existing browser suites cover local save/reload, per-project isolation, blob persistence, simultaneous room edits, offline/online delivery and replay equality. Fake client/lifecycle tests separately exercise deferred imports, transforms, duplication and fills crossing recovery or document replacement. Those fake tests are not browser durability evidence.

The E2E and load harnesses now explicitly clear ambient realtime URL/secret values before starting Next, because `next start` loads `.env`. Optional WebSocket E2E replaces them only with the throw-away local service. MongoDB/Redis URLs are local test-instance values; no environment files were changed. Disabled realtime negotiation returns 404 and falls back to HTTP/SSE; load diagnostics now identify that request path instead of reporting only a generic console error.

## Resource observations — F6 production budgets NOT VERIFIED

Environment: macOS arm64, Apple M2, 8 cores, 8 GiB RAM; Node 26.13.1, npm 11.20.0, Vitest 5.1.2, Next 16.5.1. Browser/load generator, application and databases share this machine. Existing rendering targets in `RENDERING_PERFORMANCE.md` are separate from aggregate server-history budgets and reference-device sign-off.

Finite, disposable pure materialization samples used 64 layers and 101/1,001/5,001 individually compressed rows for 100/1,000/5,000 strokes. At 5,001 rows, approximately 1.83 MB compressed expanded to 1.87 MB, producing a 1.82 MB merged update. One sample measured 162 ms decompression, 345 ms merge, 27 ms inspection, 680 ms process CPU and 365 MB process RSS at observation. These numbers include the test runner and transient buffers; they are not peak live-document memory or leak measurements. A preliminary measurement runner failed alias resolution before running any tests; it was corrected outside the repository and then completed.

Fake-HTTP offline queue samples (not browser/network evidence) observed 10/100/1,000 queued updates totaling 4,092/37,197/370,796 bytes. After a failed flush, batching retained one update of 4,011/36,306/360,916 bytes, respectively. Failed-flush time was approximately 9/9/31 ms and all local operations remained. This demonstrates preservation and growth, not a queue bound.

The documented room load harness ran one shared room, four drawers, two local Next processes for 15 seconds: 28 update requests returned 201, update latency p95 82.4 ms, measured preview delivery 714/714 with no measured loss, duplication or stream errors. Sampled per-server average CPU was 12.1%/10.4%, sampled RSS maxima 121.7/122.9 MiB; the first server's event-loop p99 averaged 14.7 ms. This small workload establishes no high-scale capacity guarantee.

Two 10-second Chromium hardware-GPU browser samples (16 room members, three bot drawers plus the human input sequence) measured 59.7/60 fps, frame p95 16.7/16.8 ms, heap 14→26/22 MiB, and one 61 ms long task/zero long tasks. The harness's DOM canvas count is not an active-context or leak metric. General browser CPU, long-duration leaks, maximum decompression expansion, production transaction/retry budgets and reference-device behavior need additional measurement.

The committed reproducible `load/canvas-validation.load.ts` benchmark additionally ran against **MongoDB 8.3.16**, using the reviewed model indexes and WiredTiger replica-set transactions. Each sample verified four committed gate increments, four additional stored rows and exactly four additional live operations after concurrent append completion:

| Operations / initial rows | Materialization unpack / merge / inspect | Four concurrent appends, total | Individual append latencies    | Observed process RSS |
| ------------------------- | ---------------------------------------- | ------------------------------ | ------------------------------ | -------------------- |
| 100 / 101                 | 3.7 / 4.9 / 8.8 ms                       | 83 ms                          | 24 / 41 / 52 / 80 ms           | 152 MiB              |
| 1,000 / 1,001             | 19.6 / 21.6 / 8.1 ms                     | 230 ms                         | 55 / 119 / 175 / 229 ms        | 252 MiB              |
| 5,000 / 5,001             | 111 / 323 / 31 ms                        | 2,161 ms                       | 672 / 1,179 / 1,652 / 2,156 ms | 1,006 MiB            |

The last sample used 1,831,399 compressed bytes and 1,872,176 decompressed bytes, with a 1,822,176-byte merged update; materialization process CPU was 677 ms. The ~1 GiB RSS observation includes test fixtures, buffers, concurrent validation, allocator behavior and test-runner overhead. It does **not** prove a leak or define a safe deployment size. It is concrete evidence that unrestricted history materialization/decompression needs F6 controls before production activation.

A third 10-second Chromium sample with a 500 μs CDP CPU sampling interval measured 59.9 fps, frame p95 16.7 ms, heap 14→22 MiB and no long tasks. Across the profiler's 14.89-second window, sampled attribution was 13,826 ms idle, 603 ms other stacks, 415 ms `(program)` and 49 ms GC. These are main-thread samples, not whole-browser OS CPU or a long-duration leak result. CPU, memory and timing vary with hardware, browser and load.

For production F6, select **explicit aggregate row, compressed/decompressed byte, document, decompression-concurrency, queue, CPU/wall-time and retry budgets together** against the intended deployment's memory and request/transaction duration. Benchmark cold/warm distributions, large binary artwork, expansion ratios and overlapping canvases, then approve safety margins and recovery behavior. Do not adopt these finite sample sizes as safe limits. Current materialization still uses unbounded row reads and `Promise.all` decompression across a history; no production defaults or new limits were introduced.

## Validation log

All commands run from the repository root. `npm run test -w web` uses only isolated local infrastructure. Local build invocations override MongoDB with `mongodb://127.0.0.1:1/drawtogether_build_guard`, Redis with an empty value and realtime with the local CSP origin; these are process variables, not environment-file edits. Build-time Google Fonts access is separate from application/provider/production access.

| Command                                                                                                                                                                                                            | Observed result                                                              | Duration      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- | ------------- |
| `npm run test -w @drawtogether/engine -- test/renderer-swap.test.ts test/store-sync.test.ts test/store.test.ts test/structure.test.ts test/convergence.test.ts`                                                    | 66 tests passed                                                              | 1.8 s         |
| `npm run test -w web -- test/yjs-runtime.test.ts test/canvas-store.test.ts test/canvas-save-api.test.ts test/canvas-sync.test.ts test/studio-lifecycle.test.ts test/maintenance.test.ts test/entitlements.test.ts` | Final focused run: 159 tests passed                                          | 13.7 s        |
| `npm run test -w @drawtogether/engine`                                                                                                                                                                             | 316 tests / 31 files passed                                                  | 9.1 s         |
| `npm run test -w @drawtogether/realtime`                                                                                                                                                                           | 32 tests / 10 suites passed                                                  | 26.5 s        |
| `npm run test -w web`                                                                                                                                                                                              | 568 tests / 55 files passed                                                  | 27.4 s        |
| `npm run test:e2e -w web -- e2e/engine-m4.spec.ts --project=webkit -g 'undo/redo rebuild' --repeat-each=5`                                                                                                         | Controlled final profile: 5 passed; earlier failed runs described above      | 92.2 s        |
| `npm run test:e2e -w web -- e2e/workspace.spec.ts -g 'rejected save'`                                                                                                                                              | Real IndexedDB recovery: 1 passed                                            | 12.1 s        |
| `ROOMS=1 PLAYERS=4 DRAWERS=4 DURATION=15 WORKERS=2 INSTANCES=2 npm run test:load -w web -- load/rooms.load.ts`                                                                                                     | Draw scenario passed; two other scenarios unselected/skipped                 | 31.1 s        |
| `BROWSERS=chromium PROFILES=desktop GPU=1 DRAWERS=3 DURATION=10 npm run test:load -w web -- load/browser.load.ts`                                                                                                  | 1 passed per run; measurements/expected disabled-realtime 404 recorded above | 24.6 / 24.5 s |
| `npm run test:e2e -w web`                                                                                                                                                                                          | 215 passed, 3 skipped, 0 failed                                              | 892.4 s       |
| `E2E_REALTIME=1 npm run test:e2e -w web -- e2e/live-handoff.spec.ts -g 'with the realtime service on'`                                                                                                             | 1 passed, 0 skipped                                                          | 15.3 s        |
| `npm run test:load -w web -- load/canvas-validation.load.ts`                                                                                                                                                       | Real MongoDB resource/persistence sample passed                              | 6.9 s         |
| `BROWSERS=chromium PROFILES=desktop GPU=1 DRAWERS=3 DURATION=10 PAGE_PROFILE=<outside-repository-path> npm run test:load -w web -- load/browser.load.ts`                                                           | Browser CPU sample passed                                                    | 22.3 s        |

| Quality command                                                                                                                                                                      | Observed result                                               | Duration |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------- | -------- |
| `NEXT_TELEMETRY_DISABLED=1 npm run typecheck`                                                                                                                                        | Web, engine and realtime passed; 13 shader sources up to date | 13.6 s   |
| `npm run lint`                                                                                                                                                                       | Web and engine passed                                         | 9.7 s    |
| `npm run format:check`                                                                                                                                                               | All matched files passed                                      | 4.5 s    |
| `NEXT_TELEMETRY_DISABLED=1 MONGODB_URI=mongodb://127.0.0.1:1/drawtogether_build_guard MONGODB_DB=drawtogether_build_guard REDIS_URL= REALTIME_URL=ws://localhost:3299 npm run build` | Passed, 32/32 pages, no Yjs duplicate-import warning          | 9.1 s    |

The local milestone gate is **READY TO COMMIT**: the final suites have no unresolved functional failures, unchanged undo assertions pass, runtime duplication is resolved and quality/build checks pass. The earlier timing failures and expected failing mutation checks remain documented. This gate does not close all of C2, approve production activation, or mark F6 production budgets verified. The final staging operation must include only the reviewed inventory below and pass `git diff --cached --check`; no push or deployment is included.

## Remaining release risks

- F6 production budgets remain NOT VERIFIED; finite samples are not a production acceptance decision.
- Any Yjs tombstone, including known-looking overwrites, conservatively prevents automatic cleanup/rewrite. Retention can be indefinite, and compaction may be attempted repeatedly. No historical classifier or repair process is silently introduced.
- The existing automatic-deletion classification/check race and trash cursor limitation remain separate lifecycle work. They are not fixed or declared safe here.
- Copy completion/recovery and further write-boundary/command-monitor hardening remain separate review work; this commit does not close all of C2.
- No multi-region/Atlas/Fly/Vercel/provider test, reference-device soak or high-scale sign-off was performed. No commit authorizes deployment or Pro layer limits above 64.

## Reviewed commit inventory

All 59 paths below are source, tests, configuration or documentation. Environment files, dependencies, `.next`, test results, CPU profiles, caches and measurement JSON are excluded. The initial 46 changed/untracked paths are included, preserving the existing C1/C2/C2-A work.

```text
README.md
apps/web/app/api/projects/[id]/duplicate/route.ts
apps/web/components/canvases/canvases-view.tsx
apps/web/components/canvases/new-canvas-dialog.tsx
apps/web/components/dashboard/nav.tsx
apps/web/components/dev/draw-harness.tsx
apps/web/e2e/canvases.spec.ts
apps/web/e2e/engine-m4.spec.ts
apps/web/e2e/global-setup.ts
apps/web/e2e/workspace.spec.ts
apps/web/eslint.config.mjs
apps/web/lib/billing/clock.ts
apps/web/lib/billing/entitlements.ts
apps/web/lib/billing/gate.ts
apps/web/lib/billing/layers.ts
apps/web/lib/billing/plans.ts
apps/web/lib/db/connect.ts
apps/web/lib/drawing/canvas-sync.ts
apps/web/lib/drawing/studio.ts
apps/web/lib/maintenance/run.ts
apps/web/lib/projects/constants.ts
apps/web/lib/projects/quota-copy.ts
apps/web/lib/projects/service.ts
apps/web/lib/rooms/constants.ts
apps/web/lib/rooms/service.ts
apps/web/lib/sync/canvas-store.ts
apps/web/lib/sync/canvas-validation.ts
apps/web/lib/sync/canvas-write-guard.ts
apps/web/lib/sync/layer-count.ts
apps/web/lib/sync/service.ts
apps/web/lib/users/delete-account.ts
apps/web/load/README.md
apps/web/load/browser.load.ts
apps/web/load/canvas-validation.load.ts
apps/web/load/harness.ts
apps/web/models/CanvasDoc.ts
apps/web/models/CanvasUpdate.ts
apps/web/models/User.ts
apps/web/next.config.ts
apps/web/test/canvas-save-api.test.ts
apps/web/test/canvas-store.test.ts
apps/web/test/canvas-sync.test.ts
apps/web/test/delete-account-api.test.ts
apps/web/test/entitlements.test.ts
apps/web/test/helpers/replset.ts
apps/web/test/maintenance.test.ts
apps/web/test/studio-lifecycle.test.ts
apps/web/test/yjs-runtime.test.ts
docs/perf/C2A_STABILIZATION.md
packages/engine/src/doc/index.ts
packages/engine/src/doc/store.ts
packages/engine/src/doc/structure.ts
packages/engine/src/doc/validate.ts
packages/engine/src/render/renderer.ts
packages/engine/test/convergence.test.ts
packages/engine/test/renderer-swap.test.ts
packages/engine/test/schema.test.ts
packages/engine/test/store-sync.test.ts
packages/engine/test/structure.test.ts
```
