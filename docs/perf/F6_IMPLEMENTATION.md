# F6 measured optimizations — 2026-12-17

This report continues the [audit](F6_AUDIT.md), which was completed before changing application code. Baseline was a clean `main` at `50605b957e5e817d30a1b8b8601ccba3e5a00bd9`, also observed on `origin/main` by read-only remote inspection. All work uses synthetic local fixtures and isolated test services. No production capacity or deployment claim follows from it.

## Finding → implementation → regression

### Disposed Yjs store observers

The audit reproduced three retained observers per wrapper on an externally retained document: 100 create/destroy cycles increased per-kind observer counts from 1 to 101. `YDocStore` now retains and unregisters its own shallow/deep callbacks and update subscriptions using exported Yjs APIs. Destroy remains idempotent and leaves the caller's document, its artwork and unrelated observers alive. After correction all three probe counts stay zero across the same cycles.

`doc-lifecycle.test.ts` verifies exact callback identity in public observe/unobserve calls over 100 wrappers, update listener detachment, repeated destruction, other live wrappers and byte-preserved shared artwork. Production code does not depend on Yjs internal counters; the profiling probe alone reads version-specific counters. Undo depth stays **200**: after 500 edits, 200 undos leave 300 operations. No history truncation, manual UndoManager surgery or GC-policy change was made.

### History merge and sync queue CPU

Flat 5,001-way update merging took 265–287 ms in the audit. `mergeDocumentUpdates()` uses balanced 64-way merges through the exported `Y.mergeUpdates` API, without integrating into a GC-enabled document. Both room materialization and queued client batching call it. Empty/single cases, byte preservation, pending dependencies, deleted/overwritten/opaque history and eventual convergence are covered in five engine cases (including 5,001 updates and ten randomized reversed/duplicate/dependency-delayed deliveries).

The owner's transaction still reloads and validates the complete room history on every attempt. No drawing fast path, stale cache, per-instance canvas lock, transaction reordering, entitlement change or 64-layer policy change was introduced. Original source-row preservation and automatic-rewrite admission are unchanged. The fake-503 queue probe retains its failed merged batch instead of discarding changes.

### Native codec pressure

One process-wide FIFO admits four active stored-codec jobs, shared across separately bundled route copies. `AsyncLocalStorage.snapshot()` preserves the initiating context while a previous caller releases a permit. Success/error both release it; errors still reach the caller. The normal Node/libuv pool and measured width 1/4/16 comparisons informed this scheduling width; it is **not** an approved production resource budget.

Small compressed output buffers now use exact dedicated backing storage. An intermediate shared-pool approach passed the original loose unit assertion but **failed measurement** on Node 26: the pool-size-dependent heuristic left 109 MB of backing storage for 1.83 MB of data (Node 26 uses a 64 KiB pool, larger than the usual 16 KiB native chunk, so its compaction condition did not hold). That approach was corrected, not accepted. The strengthened test requires exact backing-byte totals. Final observed 5,001-row backing storage is 1,828,653 bytes for 1,828,653 payload bytes, versus 82,065,600 backing bytes in the baseline sample. Synthetic IDs change compressed sizes slightly between runs. The 4 KiB small-output cutoff is an allocation strategy, not an admission limit; large buffers are left intact to avoid a second full copy. The stored codec, decompressed bytes, request protocol, and 64 MiB per-row expansion guard remain unchanged.

Three web tests cover cross-module width/FIFO/context, error recovery and round trips, and exact small-buffer retention. Existing persistence tests cover rejected-update atomicity, grandfathering, malformed recovery, original row IDs/bytes, compaction/archive and solo-repack protections. They run against real local MongoDB replica-set transactions, not fake MongoDB.

## Deferred changes and operational limits

No new database index was justified: the 5,001-row history query uses the existing compound index, examines the necessary rows and has no blocking sort or collection scan (~4 ms local query time). Materialization/merge/native allocation dominate this fixture. No package/version, schema/index, billing, renderer or environment file changes were made. No speculative undo-depth reduction, history deletion, automatic tombstone normalization or rendering optimization was made.

The codec queue still admits an unbounded number of **waiting** jobs. Room reads still load all history rows and create promises for them. Existing individual guards are 1,000,000-byte room updates, 4,000,000-byte solo-save wire bodies, 32 MiB solo-save raw bodies, and 64 MiB stored-row expansion; they do not bound aggregate histories. HTTP gzip work is outside the stored-codec scheduler. Total compressed/decompressed bytes, materialized Yjs size, CPU/wall time, transaction retries and concurrent-request admission have no newly approved aggregate bounds. Tombstone-bearing history can grow indefinitely and trigger repeated expensive compaction attempts. The existing automatic-deletion classification/check race, trash cursor limitation and separate C2 follow-ups are unchanged.

Production/CI capacity, approved deployment-specific budgets, large binary/expansion distributions, multi-owner/multi-instance stress, long mobile/browser/socket/SSE soak and heap-dominator analysis remain evidence gaps. Existing renderer targets (including unchanged 30/150 ms undo requirements on hardware GL) are retained; reference-device sign-off is not established by this Mac's results. A 12-navigation forced-GC browser sample cannot prove absence of every detached object or long-lived leak.

## Evidence storage and reproducibility

Raw JSON is retained outside the repository at `/tmp/drawtogether-f6`; command logs and exit/duration records are at `/tmp/drawtogether-final-OrCDN9/{f6-*.log,runs.jsonl}` for this session. These temporary paths are evidence for this machine, not committed artifacts. [Load README](../../apps/web/load/README.md) documents executable commands and the optional read-only baseline transform. The baseline transform reads four files from `50605b9` with `git show` into the test process only; it never changes the checkout. Process RSS includes Vitest, fixtures, drivers and allocator-retained pages. MongoDB is a different process and is reported separately.

One initial typecheck failed on missing explicit parameter types in the new optional reference-config callback; the types were added and the subsequent root typecheck passed. No application assertion was weakened. Vite warns about the existing CommonJS `.ts` load config under a future native-loader default; Node tests also emit an experimental localStorage warning and Playwright emits color-environment warnings. They are recorded rather than filtered.

## Browser observations

The new real-browser probe passed 12 full navigation/draw/save/IndexedDB cycles on both builds. Baseline forced-GC heap was 9.80→10.15 MB; optimized build 9.81→10.21 MB. Optimized observations retained one document, 1,724 DOM nodes, 893→894 listeners and one active drawing GL context, with no page errors. This small difference is not evidence of a browser memory improvement or regression. Initialization (including navigation/server/automation) ranged 808–1,650 ms before and 656–1,480 ms after; these are noisy samples, not a new SLO.

The full-suite Chromium drawing sample (software SwiftShader) recorded frame interval p95 16.8 ms, p99 40.2 ms, max 164.9 ms; frame CPU p95 0.2 ms and pointer-up commit 6.8 ms. Latest undo was 12.5 ms, 2,000-operation distributed undo 29.8 ms, but the recorded 4,000-operation stacked case was **1,676 ms**. Existing software-GL timing exclusions remain unchanged. This outlier remains an optimization candidate requiring its own hardware/CPU profile; no speculative renderer change or hidden performance PASS is made here.

## Final controlled samples

All times are milliseconds. Fresh reference/optimized database cases ran sequentially after the browser suite, with 5,001 compressed rows and four concurrent appends. The reference transform logged all four baseline source substitutions. Results are sorted individual append-request latency samples, not percentiles or production guarantees.

| Measurement | Baseline/reference | Optimized |
| --- | --- | --- |
| Four append latencies | 507 / 909 / 1,514 / 2,045 | 391 / 567 / 735 / 937 |
| Worker `ps` RSS after appends | 1,047 MiB | 657 MiB |
| Separate `mongod` `ps` RSS at that observation | 91.6 MiB | 116.5 MiB |
| Worker JS heap after appends | 177.7 MB | 39.8 MB |
| Worker JS heap after forced GC | 36.2 MB | 36.6 MB |
| Compressed-row retained backing bytes (codec probe) | 82,065,600 | 1,828,652 |
| Codec pack/unpack 5,001 rows | 106 / 128 | 116.5 / 101.6 |
| Warm grouped merge sample | Flat 265–287 | Group-64 62.7 |
| Fake-503 queued flush, 5,000 updates | 284 | 119 |
| Shared-doc observers after 100 destroyed wrappers | 101 per relevant observer kind | 0 |

The original ~1 GiB belongs to the application/**Vitest worker**, not MongoDB or a sum of processes. These worker figures include fixture construction, imports, native codec/allocator memory and driver buffers; they are not an isolated Next-server request allocation. Small post-GC JS heaps do not mean RSS immediately returns to baseline or prove absence of every leak. MongoDB varies independently and did not improve in this pair. The smaller 1,001-row/one-client case observed 94→87 ms, but the optimized small case overlapped a quality/build command and is exploratory only. The initial large optimized case completed in 1,194 ms; the final controlled maximum append latency was 937 ms. Keep both, rather than treating the faster result as an SLO.

Compression is not claimed faster: the exact-copy/scheduling strategy trades a small measured pack-time increase for lower retained backing storage and bounded active native work. Warm merge timings have JIT/order effects; the audit also recorded a cold group-64 sample of 198 ms. The real append comparison is the more representative end-to-end sample. The queue case uses fake failing HTTP and proves no MongoDB throughput claim.

Engine-only document sampling (no renderer; same-process size/JIT effects apply):

| Live operations | Edit p95 | Undo p95 | Redo p95 | Serialize | Replica integrate |
| --- | --- | --- | --- | --- | --- |
| 100 | 0.124 | 0.039 | 0.026 | 1.66 | 2.18 |
| 1,000 | 0.063 | 0.012 | 0.013 | 4.05 | 4.93 |
| 5,000 | 0.197 | 0.010 | 0.009 | 10.37 | 14.33 |

Undo/redo sampling includes the correctness assertion; there are 100 samples for the small case and 200 each for larger cases (unchanged undo depth). The probe verifies restoration and structural validity. Destroyed objects remain locally referenced at its post-destroy GC snapshots, so those snapshots are not an all-memory-released claim.

Hardware-browser undo samples with unchanged 30/150 ms assertions: Firefox 11/73 ms; WebKit 1/98 ms. WebKit's drawing-frame p95 was 35 ms (idle p95 40 ms), frame CPU p95 1 ms, commit 12 ms; Firefox drawing p95 18 ms, frame CPU p95 1 ms, commit 7 ms. Scheduling/idle variance and Chromium's software renderer mean these are not global 60 FPS or T2 acceptance evidence.

## Separate production-build server sample

Existing `rooms.load.ts` ran for ten seconds with two rooms × four clients, two drawers per room and two generator workers, on one local production-build Next server. It uses isolated MongoDB/Redis and HTTP/SSE, not Fly or deployed Redis. Recorded 340 live POSTs (204), 20 durable updates (201), 680/680 measured live deliveries, zero loss/duplicates/cross-room leaks/refusals and zero stream errors. The harness test itself asserts only nonzero traffic; these stronger counts come from inspecting its report, not additional assertion coverage.

| Process / metric | Observation |
| --- | --- |
| Next server RSS max / end | 205.6 / 194 MiB |
| Next V8 heap max | 85 MiB |
| Separate MongoDB RSS max | 123.9 MiB |
| Separate Redis RSS max | 5.7 MiB |
| Generator **process tree** RSS max | 557.1 MiB |
| Next `ps` CPU avg / max | 24.7% / 40.2% of one core |
| MongoDB `ps` CPU avg / max | 3.0% / 4.8% of one core |
| Live relay p95 / p99 | 15.7 / 56.5 ms |
| Durable update POST p95 (20 samples) | 100.4 ms |
| Server event-loop delay p99 / max | 13.5 / 26.02 ms |

The sampler sums descendants for each process root; the generator tree therefore overlaps its child server/database measurements. **Do not add these columns.** `ps` CPU is the OS-reported process percentage sampled over the run, not an instantaneous CPU trace. This small, short, small-history server workload differs from the 5,001-row Vitest fixture; its 206 MiB server RSS must not be used to claim a maximum or replace the heavy-history measurement. No production capacity, multi-instance sign-off, long-soak cleanup or new numeric admission budget follows from it.

## Regression and quality results

All final entries below have observed exit code **0**. Focused tests overlap full suites; do not add them as unique tests. Real MongoDB means the test launcher starts a real local `mongod` 8.3.16/WiredTiger replica set, never Atlas. Redis and Next servers are throw-away localhost test processes. Existing user services were not stopped or altered.

| Command | Result | Duration |
| --- | --- | --- |
| `npm run test -w @drawtogether/engine -- test/doc-lifecycle.test.ts test/updates.test.ts test/store-sync.test.ts test/structure.test.ts test/convergence.test.ts` | 47 passed / 5 files | 1.6 s |
| `npm run test -w web -- test/codec-resources.test.ts test/canvas-store.test.ts test/canvas-sync.test.ts test/maintenance.test.ts test/canvas-save-api.test.ts test/studio-lifecycle.test.ts` | 91 passed / 6 files; real MongoDB/Redis | 12.4 s |
| `npm run test` | Web 571 / engine 323 / realtime 32 passed | 62.4 s |
| `npm run test -w web` (after final exact-buffer correction) | 571 passed / 56 files | 27.4 s |
| `F6_BROWSER_OUT=/tmp/drawtogether-f6/browser-after.json npm run test:e2e -w web` | 216 passed, 3 skipped, no failures | 874.8 s |
| `E2E_REALTIME=1 npm run test:e2e -w web -- e2e/live-handoff.spec.ts --project=chromium --grep "with the realtime service on"` | 1 passed; actual local socket preview path | 14.0 s |
| `npm run typecheck && npm run lint && npm run format:check` | All packages/checks passed; 13 shaders up to date | 18.7 s |
| `NEXT_TELEMETRY_DISABLED=1 MONGODB_URI=mongodb://127.0.0.1:1/drawtogether_build_guard MONGODB_DB=drawtogether_build_guard REDIS_URL= REALTIME_URL=ws://localhost:3299 npm run build` | 32/32 static page-generation steps, build passed | 8.0 s |

The browser skips are the optional realtime case when disabled and Chromium-only CDP pressure input in Firefox/WebKit. The optional realtime case passed separately with its local service enabled. Browser tests include actual IndexedDB reload/project isolation/blob persistence on three engines, room offline/reconnect, personal undo/collaboration, server saves/fresh-browser loading, replay equality, and rejected-save recovery with preserved IndexedDB and no blank replacement POST. The room integration tests exercise concurrency, transaction retries/rejection, structural validation/grandfathering and protected persistence boundaries. This does not establish arbitrary interruption/multi-tab/failure combinations or production failure modes.

No Yjs duplicate-import warning was found in this task's collected `f6-*.log` files, including production builds and relevant runtime tests. Logs were not filtered. The existing production module-resolution fix remains unchanged. The earlier new-tooling typecheck failure is recorded above; final root checks pass. Formatting follows the repository's existing ignore policy (`docs` is excluded); no formatter configuration was changed.

Benchmark commands use `npm run test:load -w web -- load/f6-audit.load.ts --pool=forks --execArgv=--expose-gc` with the explicit scenario/workload variables documented in the audit/README. Each selected scenario passed; the other four are deliberately skipped. Final reference/optimized database runs took 6.0/4.2 s; controlled codec 1.8 s; document-size probe 1.4 s. The existing `rooms.load.ts` run used `LOAD_SCENARIO=draw ROOMS=2 PLAYERS=4 DRAWERS=2 DURATION=10 WORKERS=2 LOAD_OUT=/tmp/drawtogether-f6/server-load.json` and passed in 23.5 s (its two unselected scenarios skipped). These are profiling runs, not stress acceptance thresholds.

## Scope review and exact inventory

Initial Git-visible state was clean. Final state: **6 modified tracked files, 10 untracked intended files**, nothing staged; `main` and HEAD `50605b957e5e817d30a1b8b8601ccba3e5a00bd9` unchanged. Reviewed the application diff and all new source/tests/profiling/docs. Tracked diff is 100 insertions/30 deletions across six files; untracked files are not included in `git diff --stat`. `git diff --check` passed. Targeted private-key/cloud-key/payment-key/credential-URI pattern scan found no hits; manual review found synthetic fixture identities only. This is not a provider credential audit.

```text
M apps/web/lib/drawing/canvas-sync.ts
M apps/web/lib/sync/canvas-store.ts
M apps/web/lib/sync/codec.ts
M apps/web/load/README.md
M packages/engine/src/doc/index.ts
M packages/engine/src/doc/store.ts
? apps/web/e2e/f6-memory.spec.ts
? apps/web/lib/sync/codec-work.ts
? apps/web/load/f6-audit.load.ts
? apps/web/load/f6-reference.config.mts
? apps/web/test/codec-resources.test.ts
? docs/perf/F6_AUDIT.md
? docs/perf/F6_IMPLEMENTATION.md
? packages/engine/src/doc/updates.ts
? packages/engine/test/doc-lifecycle.test.ts
? packages/engine/test/updates.test.ts
```

No package/lockfile, environment, production/deployment configuration, database index or billing file was changed. New optional profiling configuration is test-only. No original user modification existed to overwrite at baseline. No Git staging/commit/push/deploy was performed. Generated `.next`, Vitest caches, test output, `next-env.d.ts` and TypeScript incremental artifacts remain ignored and are excluded from the inventory; none were manually deleted or reverted. Raw measurements remain outside the repository.

## Assessment and remaining work

**AUDIT COMPLETE for the documented bounded local scope. Implemented optimizations are locally regression-verified and ready for independent code review. Full F6 / production resource acceptance: NOT READY.**

The observer defect is fixed, retained codec backing storage is reduced, and lossless balanced merging improves the measured queue/append workloads. Existing correctness/undo/recovery/history policies remain intact. There is no unresolved functional test failure in these runs. This is not approval to stage, commit, push or deploy.

Use the environment-separated proposed gates in [the audit](F6_AUDIT.md#suggested-measurable-budgets-and-acceptance): deterministic local correctness/active-width checks; CI distributions on a specified runner before choosing numeric p95/RSS limits; production admission derived from actual per-instance constraints and measured worst-job peaks plus headroom. **F6 production aggregate resource budgets remain unmeasured/unapproved and NOT VERIFIED.** No new aggregate limit or retention rule was invented.

Remaining evidence/work, in priority order:

1. Define and approve aggregate history/queue/admission/time/retry budgets and safe rejection/recovery behavior using deployment-equivalent measurements. The stored-codec width does not solve unbounded total work, HTTP codec concurrency or multiple instances.
2. Measure multi-owner/large-binary/expansion matrices and repeated workloads with CPU/heap profiles, not only these small-stroke rows. Establish controlled CI distributions; preserve outliers and the existing undo thresholds.
3. Investigate the recorded stacked replay and WebKit frame scheduling on reference hardware before proposing renderer changes. The present measurements do not prove that an application-code optimization would remove the scheduling tails.
4. Run sustained browser/mobile/WS/SSE and multi-tab/interruption soaks, inspect heap dominators/detached objects and cleanup after reconnect. Short navigation and functional tests do not close this gap.
5. Design a separately reviewed history/compaction strategy that preserves unknown/pending/deleted bytes. Indefinite retention and repeated expensive attempts remain; do not silently garbage-collect artwork to make resource figures smaller. Separate C2/lifecycle follow-ups remain outside this change.
