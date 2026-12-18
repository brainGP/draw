# F6 capacity benchmark and history preservation

Date: December 18, 2026. Repository main, baseline HEAD dcf7d17abd4a595556498714cb39c966c6824529.

**Decision: NOT READY for a larger paid room capacity.** The current 2 MB stored / 3 MB merged / 10,000-row production append budget and ROOM_REWRITE_CEILING are unchanged. No commit, push, deployment or production access.

The earlier design-only checkpoint status below is historical. The owner subsequently approved manual checkpoint confirmation, fresh undo, retained read-only old generations and no automatic old-queue replay. A default-off implementation now exists; see the December 18 checkpoint/candidate results at the end and [the implemented protocol](F6_CHECKPOINT_EPOCH_DESIGN.md). Automatic compaction remains lossless/conservative; no old stored recovery bytes are garbage-collected.

## What was fixed, and what was deliberately preserved

The measured defect was physical inflation during ordinary lossless compaction: compressed history rows were merged and stored as an uncompressed snapshot. A roughly 2 MB stroke fixture became roughly 3.19 MB stored merely by reading it. The canvas store now chooses the smaller lossless encoding and refuses to grow total stored bytes solely to reduce row count. It preserves the same source state, owner-gated transaction, retry ordering, consumed-row-ID deletion and operation-ID union. The existing raw compaction size check and every append/rewrite ceiling remain in force.

This is **not reachability GC**. Deleting a layer is a soft flag (packages/engine/src/doc/store.ts:565). Deleting/replacing an operation removes an array item (store.ts:663), but its interned blob remains in the root blobs map (store.ts:675). Blobs/brushes are deliberately outside the browser undo scope (store.ts:158), and installed Yjs UndoManager retains deleted structs for undo. Old clients can restore operations without re-sending a blob they already believe is interned.

The inspector detects tombstones with snapshot/delete-set APIs (packages/engine/src/doc/structure.ts:52). roomRewrite (apps/web/lib/sync/canvas-store.ts:238) and withoutDeletedContent (same file:680) preserve unassessable history. Soft deletes and ordinary property overwrites can trigger this conservative policy. Yjs update merging alone does not establish application-level reachability. Original rows/bytes remain unchanged for protected histories.

See [checkpoint/epoch design](F6_CHECKPOINT_EPOCH_DESIGN.md) for the full code path, proposed protocol, undo/offline/retention decisions and future regression gates. A requirement that deleted images shrink to the empty baseline while all old undo/offline behavior remains unlimited is not claimed as implemented.

## Environment and methodology

- Apple M2; 8 cores; 8 GiB RAM; darwin/arm64, OS release 27.0.0; Node v26.13.1.
- Existing installed Vitest/Playwright/Yjs dependencies. No package or environment-file changes.
- Dedicated throw-away MongoDB replica set, local Redis and production Next build on local port 3223. The harness overrides connection settings before starting the app. No Atlas/Upstash/Vercel/Fly/Paddle access.
- Durable Yjs merge/compaction runs in the Next persistence service, **not the Fly preview server**. Actual HTTP timings below are Next /sync and /updates. Standalone algorithm timings are explicitly the Vitest worker.
- Synthetic valid 48×48 high-entropy PNG patches for image histories. Stroke fixtures use 512-point continuous subpixel random walks with pressure and accurate bounds. Actual compressed row totals are measured just below decimal 2/4/8 MB, within 2%; cryptographic/Yjs IDs vary across independent fixture generations.
- Browser: one cold web context per size/profile, Chromium software WebGL. Desktop 1440×1000; mobile Pixel 7 emulation, CPU 4×, 150 ms network latency, 1.6 Mbps down / 750 kbps up. This is not a physical phone or a production-equivalent machine.
- Navigation→workspace-ready includes document transfer/integration and application startup. Navigation→renderer-idle additionally waits for the existing renderer HUD to report no pending drawing/blob/cache work. Exact decode-only browser time is NOT MEASURED.
- JS heap sampled through CDP every 100 ms. Next and Mongo RSS sampled separately once a second. These are sampled maxima, not guaranteed high-water bounds. JS heap excludes native/GPU/external buffer memory. Failed/incomplete loads do not establish full-document peak memory.
- 10 or 20 HTTP/SSE Yjs clients use ten room participants, with two independent replicas per participant at 20 clients. The 16-participant room ceiling is not bypassed or raised. They are not twenty fully-rendering browser instances.
- Three simultaneous submission rounds: 30 requests at ten clients, 60 at twenty. Each concurrency cell resets only its own synthetic history before opening clients. Accepted operation IDs are checked in the final persisted document; rejected IDs must not be present.
- p50/p95 are empirical order statistics from these small samples. This is a local burst test, not sustained capacity or a global-latency guarantee. Rejected-request latency is separate from accepted latency.

## Browser load evidence

The baseline image cells came from the initial matrix; baseline stroke cells came from the corrected continuous-path run. The initial discontinuous random-scatter stroke trial made the software-rendered browser unresponsive and was stopped; its failed run and partial JSON are retained. It is not silently excluded or treated as a pass.

The harness was then corrected to close a context before waiting on a blocked CDP sampling request, and to record a real application error rather than wait another 180 seconds for a ready state that cannot occur. The performance target was not changed.

The following table uses the post-fix matrix when that cell has finished. An unfinished post-fix cell is explicitly NOT MEASURED; baseline values are never silently substituted for it. Heap values are observed maxima even for failed loads.

| Content | Target MB | Profile | Actual stored bytes | Ready ms | Idle ms | Peak JS heap MiB | Outcome |
| --- | --- | --- | --- | --- | --- | --- | --- |
| image | 2 | desktop | 1,991,985 | 1,218.63 | 5,140.92 | 18.34 | ready / idle observed |
| image | 2 | mobile-4x-slow4g | 1,991,985 | 14,536.11 | 18,437.66 | 16.89 | ready / idle observed |
| image | 4 | desktop | 3,992,848 | 824.98 | 5,197.97 | 19.49 | ready / idle observed |
| image | 4 | mobile-4x-slow4g | 3,992,848 | NOT MEASURED | NOT MEASURED | 12.88 | FAILED / incomplete: workspace error |
| image | 8 | desktop | 7,997,055 | 1,404.41 | NOT MEASURED | 21.45 | FAILED / incomplete: timeout |
| image | 8 | mobile-4x-slow4g | 7,997,055 | NOT MEASURED | NOT MEASURED | 12.03 | FAILED / incomplete: workspace error |
| stroke | 2 | desktop | 1,998,795 | 8,528.04 | NOT MEASURED | 32.38 | FAILED / incomplete: timeout |
| stroke | 2 | mobile-4x-slow4g | 1,998,795 | 15,064.28 | 24,239.43 | 38.37 | ready / idle observed |
| stroke | 4 | desktop | 3,999,288 | 16,070.70 | NOT MEASURED | 35.11 | FAILED / incomplete: timeout |
| stroke | 4 | mobile-4x-slow4g | 3,999,288 | NOT MEASURED | NOT MEASURED | 10.93 | FAILED / incomplete: workspace error |
| stroke | 8 | desktop | 7,999,567 | NOT MEASURED | NOT MEASURED | 138.88 | FAILED / incomplete: timeout |
| stroke | 8 | mobile-4x-slow4g | 7,999,567 | NOT MEASURED | NOT MEASURED | 12.83 | FAILED / incomplete: workspace error |

The mobile target is **under 3,000 ms**. A ready UI alone is not proof that all artwork has finished rendering. The browser controller's nominal 15-second first-server-copy timeout (apps/web/lib/drawing/studio.ts:389) is a source-derived limiting factor on slow connections; runtime application-error cells are recorded without initializing a replacement blank canvas. The individual contribution of decoding, validation, GC, shader compilation and rasterization is NOT MEASURED by a CPU profile.

Baseline observations retained for comparison:
| Content | Target MB | Profile | Baseline ready ms | Baseline idle ms | Outcome |
| --- | --- | --- | --- | --- | --- |
| image | 2 | desktop | 2,016.48 | 6,401.66 | observed |
| image | 2 | mobile-4x-slow4g | 15,010.50 | NOT MEASURED | incomplete |
| image | 4 | desktop | 1,792.77 | NOT MEASURED | incomplete |
| image | 4 | mobile-4x-slow4g | NOT MEASURED | NOT MEASURED | incomplete |
| image | 8 | desktop | 1,883.35 | NOT MEASURED | incomplete |
| image | 8 | mobile-4x-slow4g | NOT MEASURED | NOT MEASURED | incomplete |
| stroke | 2 | desktop | 8,865.65 | NOT MEASURED | incomplete |
| stroke | 2 | mobile-4x-slow4g | 15,860.46 | 25,646.10 | observed |
| stroke | 4 | desktop | 17,529.07 | NOT MEASURED | incomplete |
| stroke | 4 | mobile-4x-slow4g | NOT MEASURED | NOT MEASURED | incomplete |
| stroke | 8 | desktop | NOT MEASURED | NOT MEASURED | incomplete |
| stroke | 8 | mobile-4x-slow4g | NOT MEASURED | NOT MEASURED | incomplete |

## Persistence, merging and compaction

The worker phase below measures sequential row decompression, binary merge and structural inspection in the Vitest process. It is not a Fly or Next isolated-function timing. The real Next /sync request starts from a newly restored fixture and includes query/materialization, validation and owner-gated compaction when eligible. The baseline timing is end-to-end local HTTP. The post-fix sync phase also includes the MongoDB size-verification query before the timer is read; it is labeled accordingly, not presented as a clean HTTP-only or isolated compaction stopwatch. The durable /updates p50/p95 timers do not include that size query.

| Content | Target MB | Input stored bytes | Merged bytes | Worker unpack ms | Worker merge ms | Worker inspect ms | Next sync/compact + size-probe ms | Rows after | Stored bytes after |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| image | 2 | 1,991,985 | 1,988,051 | 9.93 | 5.28 | 4.85 | 99.30 | 1 | 1,935,525 |
| image | 4 | 3,993,676 | 3,985,601 | 14.38 | 10.77 | 8.70 | 124.59 | 1 | 3,880,113 |
| image | 8 | 7,997,055 | 7,980,701 | 25.35 | 26.51 | 15.92 | 342.83 | 1 | 7,769,467 |
| stroke | 2 | 1,999,756 | 3,195,466 | 45.15 | 41.17 | 20.53 | 159.61 | 1 | 1,736,758 |
| stroke | 4 | 3,998,727 | 6,387,811 | 90.80 | 117.23 | 13.25 | 355.43 | 1 | 3,473,839 |
| stroke | 8 | 7,998,968 | 12,764,235 | 151.79 | 289.73 | 72.29 | 662.43 | 4787 | 7,998,968 |

The 8 MB stroke snapshot exceeds the unchanged 12,000,000-byte raw compaction limit; it remains thousands of rows even though it is below the broader rewrite ceiling. No limit was relaxed to force a rewrite. Approximately 2 MB compressed strokes can already exceed the unchanged 3 MB merged append budget.

Before/after the physical compaction correction:
| Content | Target MB | Before stored after sync | After stored after sync | Before HTTP ms | After sync + size-probe ms |
| --- | --- | --- | --- | --- | --- |
| image | 2 | 1,988,051 | 1,935,525 | 90.35 | 99.30 |
| image | 4 | 3,985,601 | 3,880,113 | 117.69 | 124.59 |
| image | 8 | 7,980,701 | 7,769,467 | 304.04 | 342.83 |
| stroke | 2 | 3,192,799 | 1,736,758 | 168.61 | 159.61 |
| stroke | 4 | 6,387,553 | 3,473,839 | 361.67 | 355.43 |
| stroke | 8 | 7,998,537 | 7,998,968 | 586.00 | 662.43 |

Before values for one-row compaction are the raw merged row returned by /sync, as implemented by the original writer; the regression fixture independently establishes raw-snapshot growth. After values are queried with MongoDB $binarySize. These are independently generated equivalent workloads, not a claim that randomized update IDs make every fixture byte-identical across runs. The new regression instead compares the exact source update bytes with the decompressed stored result within one run.

Compaction preserves history and content; it does not fix unreachable-asset retention. Latency variation in single runs is not evidence of an overall rendering or memory improvement.

## Concurrent durable writes: before and after

All refusal statuses in these matrices were 413. A refusal is expected above the unchanged stored/merged budget; it is not a dropped accepted update or usable higher-plan capacity. p95 of fast refusals must never be advertised as accepted drawing latency.

### Before physical fix

| Content | MB | Clients | Accepted/attempted | Rejected | Accepted p50 ms | Accepted p95 ms | All-response p95 ms | Accepted missing | Rejected persisted | Next RSS MiB | Mongo RSS MiB |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| image | 2 | 10 | 30/30 | 0 | 79.36 | 139.84 | 139.84 | 0 | 0 | 215.90 | 141.90 |
| image | 2 | 20 | 18/60 | 42 | 129.86 | 242.30 | 215.03 | 0 | 0 | 324.30 | 151.40 |
| image | 4 | 10 | 0/30 | 30 | NOT MEASURED | NOT MEASURED | 48.33 | 0 | 0 | 353.10 | 204.80 |
| image | 4 | 20 | 0/60 | 60 | NOT MEASURED | NOT MEASURED | 79.85 | 0 | 0 | 415.60 | 227.30 |
| image | 8 | 10 | 0/30 | 30 | NOT MEASURED | NOT MEASURED | 374.39 | 0 | 0 | 433.10 | 272.10 |
| image | 8 | 20 | 0/60 | 60 | NOT MEASURED | NOT MEASURED | 77.74 | 0 | 0 | 403.20 | 195.20 |
| stroke | 2 | 10 | 0/30 | 30 | NOT MEASURED | NOT MEASURED | 43.33 | 0 | 0 | 456.50 | 232.90 |
| stroke | 2 | 20 | 0/60 | 60 | NOT MEASURED | NOT MEASURED | 76.54 | 0 | 0 | 466.40 | 283.40 |
| stroke | 4 | 10 | 0/30 | 30 | NOT MEASURED | NOT MEASURED | 48.32 | 0 | 0 | 469.80 | 210.30 |
| stroke | 4 | 20 | 0/60 | 60 | NOT MEASURED | NOT MEASURED | 77.69 | 0 | 0 | 481.60 | 249.60 |
| stroke | 8 | 10 | 0/30 | 30 | NOT MEASURED | NOT MEASURED | 104.79 | 0 | 0 | 701.90 | 151.90 |
| stroke | 8 | 20 | 0/60 | 60 | NOT MEASURED | NOT MEASURED | 328.85 | 0 | 0 | 747.50 | 109.30 |

### After physical fix

| Content | MB | Clients | Accepted/attempted | Rejected | Accepted p50 ms | Accepted p95 ms | All-response p95 ms | Accepted missing | Rejected persisted | Next RSS MiB | Mongo RSS MiB |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| image | 2 | 10 | 30/30 | 0 | 101.34 | 174.14 | 174.14 | 0 | 0 | 223.70 | 161.80 |
| image | 2 | 20 | 60/60 | 0 | 167.74 | 374.33 | 374.33 | 0 | 0 | 330.40 | 175.40 |
| image | 4 | 10 | 0/30 | 30 | NOT MEASURED | NOT MEASURED | 42.34 | 0 | 0 | 374.10 | 223.80 |
| image | 4 | 20 | 0/60 | 60 | NOT MEASURED | NOT MEASURED | 78.66 | 0 | 0 | 412.80 | 223.50 |
| image | 8 | 10 | 0/30 | 30 | NOT MEASURED | NOT MEASURED | 506.28 | 0 | 0 | 454.50 | 323.20 |
| image | 8 | 20 | 0/60 | 60 | NOT MEASURED | NOT MEASURED | 392.32 | 0 | 0 | 359.50 | 257.70 |
| stroke | 2 | 10 | 0/30 | 30 | NOT MEASURED | NOT MEASURED | 171.27 | 0 | 0 | 353.90 | 198.60 |
| stroke | 2 | 20 | 0/60 | 60 | NOT MEASURED | NOT MEASURED | 396.95 | 0 | 0 | 392.40 | 201.50 |
| stroke | 4 | 10 | 0/30 | 30 | NOT MEASURED | NOT MEASURED | 57.27 | 0 | 0 | 395.10 | 174.60 |
| stroke | 4 | 20 | 0/60 | 60 | NOT MEASURED | NOT MEASURED | 93.13 | 0 | 0 | 417.90 | 173.00 |
| stroke | 8 | 10 | 0/30 | 30 | NOT MEASURED | NOT MEASURED | 156.37 | 0 | 0 | 723.40 | 216.50 |
| stroke | 8 | 20 | 0/60 | 60 | NOT MEASURED | NOT MEASURED | 182.50 | 0 | 0 | 732.10 | 105.60 |


After the fix the 2 MB image fixture accepted all 60 requests at 20 clients instead of 18/60, because lossless packing recovered encoding overhead. Its accepted p95 still exceeded 200 ms. This is not a budget increase. A 2 MB stroke fixture remains refused because its merged state is already over 3 MB. 4/8 MB accepted-update latency is **NOT MEASURED under a larger Pro allowance**: that allowance does not exist and production guards were deliberately left enabled.

All tested matrices had zero missing accepted operation IDs, zero persisted rejected IDs and zero transport failures. These are durable-state checks, not measurements of preview delivery or dropped SSE/WebSocket frames.

## Original decision and gaps before the approved checkpoint/candidate experiment

This section records the first unchanged-budget experiment. Its implementation-status statements are historical; the later approved checkpoint and larger-candidate measurements are reported below.

- **No measured size is approved as meeting both the mobile <3 s and accepted p95 <200 ms targets across the required profiles/concurrency. Do not raise Pro capacity from this evidence.**
- Readable legacy 4/8 MB snapshots are not proof they can accept new writes under today's 2/3 MB budget. An enlarged stored cap alone would not resolve the merged-state cap or rendering costs.
- Next sampled RSS approached three quarters of a GiB in the larger cases. MongoDB was sampled as a separate process. Neither is per-canvas memory; both include warmed caches, allocators and prior cells. Worker memory fields are stage snapshots, not measured worker peaks. No leak fix or stable memory reduction is claimed.
- Conservative tombstone retention remains; deleted/overwritten/unknown/pending content is not reclaimed. Repeated rewrite attempts and indefinite protected-history retention remain operational risks. The new physical packing rule cannot solve those policy/protocol problems.
- Browser native/GPU memory and a guaranteed true peak: **NOT MEASURED**. Physical low-end phones: **NOT MEASURED**. Twenty fully-rendering browser instances: **NOT MEASURED**.
- Fly preview memory/latency, cross-machine Redis fan-out and peer-delivery drops: **NOT MEASURED**. The persistence benchmark is Next HTTP/SSE, not Fly preview capacity.
- Isolated compaction CPU/peak-memory profiling inside the real Next function: **NOT MEASURED**; worker timings and real HTTP/RSS samples are separated above.
- Larger-cap accepted writes, sustained duration, repeated independent distributions, production-equivalent Vercel memory/CPU and international networking: **NOT MEASURED / NOT VERIFIED**.
- At that first baseline, checkpoint pixel-equivalence, old-undo boundary semantics and old-epoch retention were **NOT IMPLEMENTED / awaiting policy approval**. The owner later approved the policy; current implementation and validation status are below. Automatic old-queue rebase remains intentionally unsupported.
- The pathological scatter-stroke browser run was interrupted after becoming unresponsive. It remains a resource-risk observation, not a completed latency measurement or a measured leak/GC diagnosis.

## Reproduction and validation

Run each performance command separately to avoid profiling test-suite contention. Every server/database is a fresh local test fixture; never substitute a production URI.

~~~sh
env -u REALTIME_TICKET_SECRET LOAD_OUT=/tmp/canvastogether-capacity.json npm run test:load -w web -- load/canvas-capacity.load.ts
env -u REALTIME_TICKET_SECRET F6_CAPACITY_MODE=browser LOAD_OUT=/tmp/canvastogether-f6-capacity-browser-after.json npm run test:load -w web -- load/f6-capacity.load.ts
env -u REALTIME_TICKET_SECRET F6_CAPACITY_MODE=clients LOAD_OUT=/tmp/canvastogether-f6-capacity-after.json npm run test:load -w web -- load/f6-capacity.load.ts
env -u REALTIME_TICKET_SECRET npm run check
env -u REALTIME_TICKET_SECRET NEXT_TELEMETRY_DISABLED=1 MONGODB_URI=mongodb://127.0.0.1:1/canvastogether_build_guard MONGODB_DB=canvastogether_build_guard REDIS_URL= REALTIME_URL=ws://localhost:3299 npm run build
env -u REALTIME_TICKET_SECRET SHOTS=/tmp/canvastogether-plan-shots npm run test:e2e -w web -- canvases.spec.ts plan.spec.ts --project=chromium --output=/tmp/canvastogether-plan-final-browser-results
~~~

- Initial binary snapshot sample: 1 test PASS, 898 ms.
- Initial all-in-one matrix: 1 test FAIL, 750.57 s. Image cells completed; the discontinuous stroke/browser run was stopped and its raw partial evidence retained.
- Corrected continuous-stroke browser baseline: 1 test PASS, 258.30 s; performance failures/timeouts are data, not acceptance passes.
- Fresh client baseline: 1 test PASS, 44.29 s.
- Fresh client after physical fix: 1 test PASS, 48.67 s.
- Post-fix full browser matrix: 1 audit test PASS, 386.65 s, all twelve cells recorded. Per-cell application errors/timeouts remain visible above. A passing audit harness does not mean performance targets pass.
- Full check actually passed: web 695 tests / 67 files; engine 323 / 33; realtime 32. Typecheck, lint and formatting passed as configured. One existing unused-eslint-disable warning remains in billing-buttons.tsx. Docs are excluded by the existing Prettier ignore file.
- Guarded production build actually passed, 39/39 pages. It used an unreachable localhost database guard and empty Redis, not production.
- The broad earlier UI run had 30 PASS / 1 stale quota-copy assertion FAIL; that fixture was updated from 100 to 20. Final focused Plan/canvas browser validation: 12 PASS, 0 failed, 0 skipped (31.4 s), including the corrected restore-copy fixture. This does not silently relabel the earlier failed run.

New focused persistence coverage asserts: compressed-history compaction never inflates stored bytes; the decompressed stored snapshot equals the exact source state; known deleted PNG content retains nonempty original rows/IDs/bytes; automatic compaction/archive/standalone GC preserve it; undo/redo and a reconnecting replica still have their binary references. Existing concurrent-append/compaction and rollback tests remain enabled. These are real isolated MongoDB tests, not mock persistence.

Raw local evidence (not committed or published): /tmp/canvastogether-capacity.json; /tmp/canvastogether-f6-capacity-initial.json; /tmp/canvastogether-f6-capacity-stroke.json; /tmp/canvastogether-f6-capacity-clients.json; /tmp/canvastogether-f6-capacity-after.json; /tmp/canvastogether-f6-capacity-browser-after.json. The initial matrix failure remains in /tmp/canvastogether-f6-capacity.log. Matching benchmark logs retain each separate run. /tmp/canvastogether-plan-final-check.log contains the final passing check; intermediate check logs reused that path and are not preserved separately. During implementation, the new reproduction fixture needed larger compressible geometry, and a test BSON Binary conversion was corrected to read nonempty hydrated Buffer bytes; no assertion was weakened. The earlier failed browser traces remain in apps/web/test-results; final UI results use /tmp/canvastogether-plan-final-browser-results. Ordinary ignored caches remain; none were manually deleted. A prior failed Turbopack build cache was preserved at /tmp/canvastogether-turbopack-cache-1797554501594779000.

## Historical closure before checkpoint approval

**AUDIT INCOMPLETE for production capacity approval / NOT READY to increase Pro capacity.** The requested local cells and quality checks are reported, with failures and measurement gaps above. Checkpoint/epoch reclamation requires the owner's separate undo/offline/retention acceptance decision; do not enable destructive GC from this report.

## Historical working-tree scope before checkpoint implementation

The working tree already contained the ongoing Plan redesign/quota/export changes from the preceding authorized request. Those are preserved and included below so the full uncommitted scope is reviewable. This follow-up adds history/epoch design, capacity harness/fixtures, focused retention/non-inflation tests and the lossless compaction correction. It does not implement epoch migration, change C1 billing rules, alter append/rewrite budgets, install packages, change environment files, stage, commit, push or deploy.

Complete Git-visible file inventory at report generation (M = modified tracked; ?? = untracked):

~~~text
 M HANDOFF.md
 M apps/web/app/(app)/(dashboard)/settings/plan/page.tsx
 M apps/web/app/page.tsx
 M apps/web/components/rooms/timelapse.tsx
 M apps/web/components/workspace/export-dialog.tsx
 M apps/web/components/workspace/panels.tsx
 M apps/web/components/workspace/workspace-shell.tsx
 M apps/web/e2e/canvases.spec.ts
 M apps/web/e2e/plan.spec.ts
 M apps/web/e2e/rooms.spec.ts
 M apps/web/e2e/site.spec.ts
 M apps/web/lib/billing/plan-limits.mjs
 M apps/web/lib/drawing/studio.ts
 M apps/web/lib/projects/constants.ts
 M apps/web/lib/projects/service.ts
 M apps/web/lib/rooms/service.ts
 M apps/web/lib/site/seo.ts
 M apps/web/lib/sync/canvas-store.ts
 M apps/web/models/CanvasUpdate.ts
 M apps/web/test/canvas-store.test.ts
 M apps/web/test/entitlements.test.ts
 M apps/web/test/games-api.test.ts
 M apps/web/test/hardening-api.test.ts
 M apps/web/test/project-service.test.ts
 M apps/web/test/projects-api.test.ts
 M apps/web/test/room-expiry-reset.test.ts
 M apps/web/test/studio-lifecycle.test.ts
?? apps/web/app/api/billing/features/route.ts
?? apps/web/lib/billing/export-policy.ts
?? apps/web/lib/billing/use-features.ts
?? apps/web/load/canvas-capacity.load.ts
?? apps/web/load/capacity-fixtures.ts
?? apps/web/load/f6-capacity.load.ts
?? apps/web/test/export-policy.test.ts
?? docs/F6_CAPACITY_BENCHMARK.md
?? docs/F6_CHECKPOINT_EPOCH_DESIGN.md
?? docs/PLAN_FEATURES.md
~~~

## December 18: approved checkpoint and 8 MB candidate experiment

The owner approved the following acceptance definition after the original matrix: **initial preview / usable UI <3 seconds** on the throttled mobile profile; full artwork load is measured separately. **Accepted durable-update p95 <200 ms** remains required. The old full-artwork-under-3-seconds interpretation is superseded explicitly, not silently relaxed.

The candidate is 8,000,000 stored bytes / 16,000,000 merged bytes / 10,000 rows, available only to Pro with the default-off flag. The merged candidate is based on observed ~12.77 MB raw stroke fixtures plus a maximum 1 MB append; it is a test candidate, not a production-safe budget. The unchanged Free/default append budget and ROOM_REWRITE_CEILING remain in force without the flag. The harness passes the flag only to its own isolated server.

### Candidate durable concurrency baseline

Existing production-style Next HTTP/SSE server, isolated Mongo replica set/Redis, same M2/8 GiB machine and fixture families. Three submission rounds. This baseline predates removal of redundant same-transaction epoch queries; any later measurement must be labelled separately.

| Content | Target MB | Clients | Accepted / attempted | Rejected statuses | Accepted p50 ms | Accepted p95 ms | Next sampled RSS MiB | Mongo sampled RSS MiB | p95 gate |
| --- | ---: | ---: | ---: | --- | ---: | ---: | ---: | ---: | --- |
| image | 2 | 10 | 30/30 | none | 119.02 | 209.89 | 325.6 | 160.7 | FAIL |
| image | 2 | 20 | 60/60 | none | 195.24 | 421.04 | 326.0 | 165.6 | FAIL |
| image | 4 | 10 | 30/30 | none | 159.67 | 323.67 | 366.2 | 204.1 | FAIL |
| image | 4 | 20 | 60/60 | none | 305.77 | 748.13 | 356.4 | 125.1 | FAIL |
| image | 8 | 10 | 30/30 | none | 373.43 | 890.36 | 373.8 | 177.5 | FAIL |
| image | 8 | 20 | 60/60 | none | 584.59 | 1277.00 | 400.6 | 202.2 | FAIL |
| stroke | 2 | 10 | 30/30 | none | 167.70 | 385.44 | 410.6 | 134.8 | FAIL |
| stroke | 2 | 20 | 60/60 | none | 342.10 | 1041.20 | 385.1 | 145.9 | FAIL |
| stroke | 4 | 10 | 30/30 | none | 400.32 | 861.61 | 421.1 | 171.5 | FAIL |
| stroke | 4 | 20 | 60/60 | none | 709.19 | 1739.99 | 401.2 | 107.4 | FAIL |
| stroke | 8 | 10 | 5/30 | 413: 25 | 747.65 | 1357.39 | 748.0 | 168.0 | FAIL |
| stroke | 8 | 20 | 5/60 | 413: 55 | 752.70 | 1244.53 | 750.3 | 114.2 | FAIL |

All accepted operation IDs were present after readback; no rejected IDs persisted; no transport failures. At 8 MB, the stroke fixture nearly fills the stored limit, so additional strokes legitimately encounter 413. Five accepted requests per concurrency cell are too few to establish useful steady-state capacity. Rejections are not counted as fast successful work. The larger image fixtures accept all requests but still fail latency.

### Browser matrix after progress-aware loading and HUD correction

UI measurement here is navigation → load-event completion → actual Canvas history click/dialog response. It proves hydration/interaction, not just server HTML. Because it waits for the page load event first, it is a conservative interaction observation, not a measurement of the earliest possible interactive paint. Full artwork is navigation → renderer idle, now including terminal idle transitions previously suppressed by the HUD throttle. No fixture thumbnail was seeded: **actual thumbnail-preview decoding is NOT MEASURED**, and a skeleton is never labelled artwork.

| Content | Target MB | Profile | UI interaction ms | Full artwork ms | Peak sampled JS heap MiB | Application error |
| --- | ---: | --- | ---: | ---: | ---: | --- |
| image | 2 | desktop | 1312.64 | 4761.46 | 18.33 | none |
| image | 2 | mobile-4x-slow4g | 3693.37 | 18361.70 | 18.67 | none |
| image | 4 | desktop | 1001.27 | 4853.39 | 18.88 | none |
| image | 4 | mobile-4x-slow4g | 3669.28 | 28073.65 | 18.03 | none |
| image | 8 | desktop | 467.55 | 5952.01 | 26.25 | none |
| image | 8 | mobile-4x-slow4g | 3686.64 | 49194.77 | 23.52 | none |
| stroke | 2 | desktop | 393.63 | 8380.99 | 29.25 | none |
| stroke | 2 | mobile-4x-slow4g | 4072.25 | 23854.71 | 28.28 | none |
| stroke | 4 | desktop | 354.35 | 15920.59 | 27.34 | none |
| stroke | 4 | mobile-4x-slow4g | 3885.63 | 39924.68 | 33.86 | none |
| stroke | 8 | desktop | 494.22 | 32012.15 | 135.20 | none |
| stroke | 8 | mobile-4x-slow4g | 3906.16 | 75691.69 | 135.29 | none |

Every full-artwork load completed in this matrix; the earlier large-mobile load failures are preserved as historical evidence, not relabelled passes. The inactivity timeout permits continuing transfer beyond 15 seconds; a stalled request still aborts. The client also mirrors the existing 64 MiB raw response guard and cancels outstanding pulls at disposal. That per-document guard is not an aggregate CPU/RSS/concurrency acceptance budget.

Raw evidence: `/tmp/canvastogether-epoch-capacity-clients.json` and matching `.log` (1 audit test PASS, 73.12 s); `/tmp/canvastogether-epoch-capacity-browser.json` and matching `.log`. A passing audit harness means its consistency assertions passed; it does not make a failed performance cell acceptable.

### Latest validation (December 18, branch `f6-checkpoint`)

The owner's full check on the checkpoint branch (`env -u REALTIME_TICKET_SECRET npm run check`): typecheck, lint, Prettier and tests pass; web 715 tests / 69 files, engine 329 / 34, realtime 32. The earlier counts above (web 695, engine 323) predate the checkpoint work. The one lint warning (unused eslint-disable in `billing-buttons.tsx`) has been removed. The checkpoint browser test (`e2e/checkpoint.spec.ts`) and the load harnesses are not part of `npm run check`; run them separately before any rollout review.

### Release decision and remaining gaps

**Do not enable the 8 MB Pro flag.** The measured accepted p95 gate fails. Manual checkpoint is separately default-off until homogeneous protocol-aware server rollout and review. Neither experiment changes production configuration in this task.

F6 aggregate production budgets, production-equivalent Vercel/Fly process limits, high-entropy 8 MB response/large recovery-export delivery through the actual hosting adapter, physical mobile/native GPU memory, sustained/cross-machine preview latency, new-epoch HTTP preview cost, aggregate retained-generation storage, and repeated-run percentiles are **NOT VERIFIED**. Large-response adapter limits need explicit verification/chunking review before enabling 8 MB; localhost success does not establish hosted delivery. Many retained epochs may increase index scans with the existing projectId indexes. No production indexes/migrations were executed.

Next optimization review should compare a revisioned materialized snapshot and bounded per-canvas batching. It must retain exact integrated-state schema/layer validation for every accepted update, owner entitlement serialization, rollback and epoch fencing. Reintroducing a drawing-only bypass is not acceptable. No speculative transaction/batching redesign was made merely to manufacture a p95 PASS.
