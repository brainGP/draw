# F6 audit — 2026-12-17

**AUDIT COMPLETE for the bounded local scope below. Production certification remains incomplete.** This report was written before any application-code change in this F6 task and is the specification for the subsequent measured optimizations. No production connection, package change, history deletion or Git mutation is authorized by it.

## Baseline and sources

The initial tree was clean on `main`, HEAD `50605b957e5e817d30a1b8b8601ccba3e5a00bd9`. Read-only `git ls-remote origin refs/heads/main` returned the same commit (no fetch/push). Read `apps/web/AGENTS.md`, root README, `docs/PERFORMANCE.md`, `docs/RENDERING_PERFORMANCE.md`, `docs/perf/C2A_STABILIZATION.md`, load documentation, current canvas/codec/store/client lifecycle code, installed Yjs implementation and model/index definitions. Requested `docs/README.md`, `docs/project-current-state.md` and `docs/candy-final-architecture.md` do not exist here; Candy architecture is not applicable.

Historical commit evidence: web 568, engine 316, realtime 32 tests passed; browser 215 passed/3 skipped, optional WebSocket passed, production build 32/32. The prior 5,001-row/four-append observation (~1 GiB RSS, 2.16 s) was a **test-process** observation, not a production Next-process capacity measurement. Older throughput estimates in `docs/PERFORMANCE.md` predate exact C2-A validation and must not be extrapolated to it.

## Reproducible method

Machine: Apple M2, 8 cores, 8 GiB, macOS arm64, Node 26.13.1/Yjs 13.6.33. All fixtures are synthetic. `apps/web/load/f6-audit.load.ts` selects one scenario per process, uses `process.memoryUsage()`, process resource high-water counters, sampled RSS, explicit stage snapshots, codec backing-buffer sizes, real MongoDB explain/process sampling, and optional forced GC for attribution. Forced GC is a profiling tool, not production behavior or a latency acceptance trick. Results in this task are under `/tmp/drawtogether-f6`; no user artwork is profiled.

Example commands (root; existing dependencies only):

```sh
F6_SCENARIO=codec F6_ROWS=5000 F6_WIDTH=5001 LOAD_OUT=/tmp/drawtogether-f6/codec-unbounded.json npm run test:load -w web -- load/f6-audit.load.ts --pool=forks --execArgv=--expose-gc
F6_SCENARIO=codec F6_ROWS=5000 F6_WIDTH=4 LOAD_OUT=/tmp/drawtogether-f6/codec-width4-before.json npm run test:load -w web -- load/f6-audit.load.ts --pool=forks --execArgv=--expose-gc
F6_SCENARIO=lifecycle LOAD_OUT=/tmp/drawtogether-f6/lifecycle-before.json npm run test:load -w web -- load/f6-audit.load.ts --pool=forks --execArgv=--expose-gc
F6_SCENARIO=database F6_ROWS=5000 F6_WIDTH=4 F6_CLIENTS=4 LOAD_OUT=/tmp/drawtogether-f6/db-before.json npm run test:load -w web -- load/f6-audit.load.ts --pool=forks --execArgv=--expose-gc
F6_SCENARIO=queue F6_ROWS=5000 LOAD_OUT=/tmp/drawtogether-f6/queue-before.json npm run test:load -w web -- load/f6-audit.load.ts --pool=forks --execArgv=--expose-gc
F6_BROWSER_OUT=/tmp/drawtogether-f6/browser-before.json npm run test:e2e -w web -- e2e/f6-memory.spec.ts --project=chromium
```

Each scenario skips the unselected measurement cases deliberately. Exploratory cases are single samples, not statistically established p95s. Merge comparisons run in one process and therefore have JIT/order effects; a separate cold group-64 sample is reported too. The two initial small probes overlapped briefly; do not use them for capacity limits. Before/after production-path comparisons must run separately with the same inputs/concurrency. The existing benchmark creates 64-layer documents; the attribution probe uses one layer to separate history overhead from layer count. Neither represents maximum possible binary artwork.

## Memory attribution

Real MongoDB 8.3.16/WiredTiger replica-set probe, 5,001 compressed history rows, four appends:

| Observation               | Application/Vitest worker | Separate `mongod` |
| ------------------------- | ------------------------- | ----------------- |
| Before appends (`ps` RSS) | 289 MiB                   | 134 MiB           |
| After appends (`ps` RSS)  | 1,036 MiB                 | 93 MiB            |
| JS heap after forced GC   | 34.5 MiB                  | Not a V8 process  |

`process.memoryUsage().rss` observed ~1.29 GB while `ps` reported ~1.09 GB at the adjacent observation; macOS RSS/physical accounting and sampling instants differ. Do not sum the database into the application number or equate RSS to live JS heap. The process includes Vitest, imports, fixture arrays, driver/BSON values, native codec allocations, Yjs work and allocator-retained pages. It does not include `mongod` or a Next server. The measurement shows transient/native/allocation pressure; it does **not** establish a persistent 1 GiB JS leak.

In the codec probe, 1,828,650 compressed payload bytes retained **82,065,600 bytes of distinct backing ArrayBuffers** (5,001 small buffers backed by codec output chunks). Unbounded pack/unpack scheduling and the flat merge added further pressure. Heap after GC was ~33–35 MB despite several hundred MB of RSS. Peak counters are cumulative; a post-work snapshot still has fixture references and must not be described as all content released.

Independent retained-listener defect: `packages/engine/src/doc/store.ts` registers two anonymous shallow observers and one deep observer but `destroy()` only destroys UndoManager/clears its emitter. With an externally retained/reused Y.Doc, each observer count grows from 1 to 101 after 100 create/destroy cycles. This retains disposed store closures and incurs stale work. It is distinct from the ~1 GiB allocation pressure. Fix using documented `unobserve`/`unobserveDeep` and detach store-owned update subscriptions; do not destroy a caller's shared document.

Undo depth measured **200** after 500 edits: exactly 200 undo operations were available and 300 operations remained. That is the existing `UNDO_DEPTH` contract, not a leak diagnosis. Do not shrink it, clear user history or change Yjs keep/GC semantics in this optimization. Stored tombstones/opaque history remain protected by C2-A; indefinite retention is intentional pending a separately proven policy.

## Performance and database findings

| Workload                                      | Baseline observation                                                              | Interpretation                                                              |
| --------------------------------------------- | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| 5,001 codec rows, unbounded caller scheduling | Pack 106 ms; unpack 128 ms; sampled RSS up to ~692 MB across codec/merge sequence | Native work and backing buffers, not just compressed byte total             |
| Same rows, width 1                            | Pack 197 ms; unpack 185 ms                                                        | Lower scheduling parallelism costs throughput                               |
| Same rows, width 4                            | Pack 112 ms; unpack 108 ms; after-unpack RSS ~275 MB                              | Near unbounded throughput with less transient codec pressure                |
| Same rows, width 16                           | Pack 92 ms; unpack 98 ms                                                          | Slight single-run speed difference; not a production-safe concurrency proof |
| Flat 5,001-way Yjs merge                      | 265–287 ms                                                                        | Repeated sorting/filtering over a wide decoder list is expensive            |
| Grouped 64-way merge (warm comparison)        | 55–62 ms                                                                          | Supported `Y.mergeUpdates` grouping reduces decoder fan-out                 |
| Grouped 64-way cold independent sample        | 198 ms; integrate 71 ms; serialize 7 ms                                           | JIT/ordering matters; do not claim every merge is 5× faster                 |
| Fake-HTTP solo queue, 5,000 updates / 1.85 MB | Failed flush 284 ms; one retained merged update ~1.80 MB                          | Shared merge optimization can improve queue CPU without discarding edits    |
| Real Mongo 1,001 rows / 1 append              | ~94 ms                                                                            | Small synthetic local sample                                                |
| Real Mongo 5,001 rows / 4 appends             | 644 / 943 / 1,401 / 1,956 ms                                                      | Owner serialization plus repeated materialization; preserve serialization   |

`explain("executionStats")` used `projectId_1__id_1` (`IXSCAN`→`FETCH`→projection), examined 5,001 keys/documents, returned 5,001 rows in ~4 ms, with no blocking SORT/COLLSCAN. Existing `{projectId:1,opIds:1}` supports known-op lookup. No missing history index was demonstrated. Adding another index cannot avoid reading all bytes required for exact validation. Do not create a new index based on this evidence.

Owner-gated appends reload history within each transaction attempt; concurrency correctly increases waiting/materialization work. Do not move checks outside the transaction, reuse a stale snapshot, exempt drawing updates or use unsafe per-instance locking/caches. Compaction/archive share the gate and original-row protections. Tombstone-bearing histories intentionally cannot be automatically compacted, so row growth and repeated attempts remain significant risks. No deletion/retention policy change is specified.

## Browser/lifecycle findings

Fresh Chromium test on the unchanged production build: 12 real 4096² canvas navigation/draw/save cycles with IndexedDB and forced-GC observations. Heap used ~9.8→10.1 MB and plateaued; each observation had one document, ~1,724 DOM nodes, 894 event listeners and one active drawing GL context. Canvas initialization ranged ~0.81–1.65 s including navigation/server/automation work. No page errors. This does not prove all detached objects are absent, or cover a 30-minute room/socket soak, mobile GPUs or SPA-only retention.

Prior measured renderer latest/older undo was WebKit 3/106 ms and Firefox 4/79 ms; the unchanged 30/150 ms thresholds must remain. The current renderer already removes the extra completed-swap frame. No new renderer bottleneck or redundant rendering requiring a change was demonstrated. Drawing, replay, WebSocket/SSE close/reconnect behavior and local durability have existing functional tests; historical passing results are not new heap profiles. Do not optimize those systems speculatively.

RoomConnection/RealtimeClient close paths clear timers, close EventSource/socket and release subscriptions; the server hub intentionally waits 30 s before closing the shared change stream when idle. Those source checks and existing tests are not long-soak retained-heap evidence. Preserve shared-client reference counts and React reopen semantics.

## Implementation specification and priorities

1. **P1 — disposed-store retention:** detach exactly this store's Yjs shallow/deep observers and update subscriptions on destroy. Keep destroy idempotent, preserve shared docs/other observers, and preserve all undo behavior/history depth. Regression: repeated wrappers around a retained doc, callbacks silent after destroy, independent wrapper still works.
2. **P1 — codec pressure:** bound active stored-canvas codec work process-wide (including separate Next module copies) and compact small compressed outputs into appropriately sized backing storage. Use four active operations as a measured initial scheduling width, matching the normal libuv pool rather than a claimed aggregate production budget. Compare width/throughput/memory; preserve error behavior/codecs/64 MiB per-row expansion guard. Preserve caller async context, release permits on every outcome and never drop queued work. Regression: concurrency, FIFO, error/retry, cross-module sharing/context and round-trip bytes.
3. **P1 — merge CPU/queue:** introduce a balanced merge helper built only from exported Yjs update APIs, with a measured initial fan-out of 64. Share it in server history merges and client queued-update batching. Preserve empty/single cases, dependency release, deletions, overwrites, opaque records and convergence. Require byte or semantic equivalence against legacy merge, including randomized delivery and pending histories. Stored source rows/bytes and compaction admission remain unchanged.
4. **Defer unproven changes:** no new index, materialized snapshot schema, owner-lock redesign, undo-depth/GC change, renderer rewrite, queue truncation, automatic history deletion or package update. Measure again before any follow-up.

## Suggested measurable budgets and acceptance

Existing rendering targets are documented (latest undo ≤30 ms; older undo ≤150 ms, input/commit/frame budgets and device-specific GPU budgets). They are not deployment-level history-processing budgets.

| Environment       | Proposed measurable gate (not an invented capacity guarantee)                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Local development | No disposed-store observer growth; 200-step undo contract; lossless update equivalence; active codec width ≤4 across module copies; before/after paired 1,001/5,001-row and 1/4-client workloads. Retain existing renderer thresholds.                                                                                                                                                                                                                                                                                           |
| CI                | Run correctness/concurrency regressions deterministically; publish fresh-process heap/RSS, CPU and latency artifacts for fixed workloads. Establish performance distributions on a specified runner before setting absolute RSS/p95 limits. Shared-runner noise must not silently weaken functional or renderer assertions.                                                                                                                                                                                                      |
| Production        | **NOT APPROVED/VERIFIED.** Obtain actual per-instance RAM/request-time/transaction constraints; derive admission/concurrency from measured per-job peak plus headroom. Explicitly approve aggregate row/compressed/decompressed bytes, document/nesting, expansion, queue bytes, CPU/wall time and retry limits. Current 64 MiB per-row limit does not bound a whole history. Any rejection must occur before append, preserve stored bytes and return processing/retry guidance. No numeric aggregate default is selected here. |

These optimizations reduce amplification, but do not solve unbounded total rows/bytes or aggregate concurrent request admission. Do not mark F6 production-ready just because local tests pass.

## Required verification and remaining evidence gaps

Run targeted regressions, full engine/web/realtime tests, real history persistence/rollback/concurrency/history-preservation tests, browser lifecycle/IndexedDB/replay/undo tests and optional local WebSocket E2E, followed by typecheck/lint/format/build. Re-run identical fresh-process codec/database/queue cases and record all results, including regressions/outliers.

Remaining gaps: production-equivalent memory/CPU/network/Atlas latency and failure modes; explicit approved aggregate budgets; statistical CI distributions; large binary/expansion matrix beyond these small-stroke fixtures; long mobile/browser/socket/SSE and detached-object soak; multiple simultaneous large canvases/owners; resource-safe rejection/operator recovery policy; persistent history/maintenance cost growth. The browser node/listener counts are not heap dominator proofs. No absence-of-all-leaks or scalability claim is made.
