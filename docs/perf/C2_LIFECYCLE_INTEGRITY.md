# C2 lifecycle and data integrity — 2026-12-17

This is a local implementation/evidence record, not production approval or a claim that all C2 work is complete. Existing F6 code, reports and measurements are intentional work. They were inventoried and fingerprinted before this task; none were reset, discarded or staged.

## Baseline and investigation

Initial Git state: `main`, `50605b957e5e817d30a1b8b8601ccba3e5a00bd9`, six modified tracked files, ten untracked files, nothing staged. Fingerprinted all 16 F6 paths and 194 existing files under `/tmp/drawtogether-f6` and `/tmp/drawtogether-final-OrCDN9`; baseline manifest is `/tmp/drawtogether-c2-lifecycle-baseline.json`. New execution evidence goes to `/tmp/drawtogether-c2-lifecycle`, not the original evidence directory.

Read discovered instructions (`apps/web/AGENTS.md` and installed Next server/client guidance), README, architecture/database/Redis/realtime documentation, performance records and the actual services/callers/tests. Root `AGENTS.md`, `docs/README.md` and `docs/project-current-state.md` are absent. Historical architecture text still describes planned Hocuspocus and outdated storage/retention features; current source and dated stabilization/F6 records take precedence. No package, deployment or provider work is inferred from those plans.

Current boundaries:

- Next HTTP APIs own durable changes; MongoDB holds projects, solo `CanvasDoc`, room `CanvasUpdate`, users, rooms, activity and GridFS thumbnails.
- Canvas store is the state-write boundary. Room updates/rewrite transactions take the owner gate before reloading/validating history. Solo saves use exact validation and document revision CAS. Browser Yjs state is also persisted in per-project IndexedDB, separately from remote acknowledgements.
- Fly's WebSocket service carries transient previews; Redis carries cross-instance previews/presence, while HTTP/SSE supplies durable/fallback changes. Presence keys are per connection, not one key per user. Client listeners are intentionally retained across `RoomConnection.close()/open()` for React reuse; their owners unsubscribe on disposal.
- Waiting rooms expire after 24 hours, started rooms after 30 inactive days, ended rooms after seven days. MongoDB TTL removal is asynchronous and does not cascade. Maintenance recognizes projects left after a room disappears, waits a day before deleting conclusively empty room canvases, and packs eligible quiet canvases after 30 days. Trash is eligible after 30 days. `DATA_EPOCH` protects older data as before.
- **ALREADY SAFE:** current C2-A structural validation, exact room layer counting, owner transaction retries, non-increasing grandfathering above 64, malformed read-only recovery, protected unknown/pending/tombstone history, and CAS/owner-gated rewrites. No change to these policies or the F6 merge/codec/observer optimizations was required.

## Verified defects corrected

### FIXED — automatic deletion classification race

Maintenance's initial classification was outside the deleting transaction, and a recent append need not update `Project.updatedAt` because activity touches are throttled. Timestamp comparison alone therefore could delete newly appended drawing.

Automatic deletion now repeats its policy check after taking the room owner's transaction gate, before deleting the project. The original project filter is also checked in that transaction. Empty-room deletion verifies the room is still absent and the complete state is conclusively empty; trash deletion preserves uncertain/unreadable content. Every transaction retry repeats classification. The classifier is a read-only committed-state read while the gate is held, not a nested owner transaction. Room appends cannot commit through that gate; solo writers conflict with the actual project deletion as described below. Archive/repack admission remains conservative.

### FIXED — stale solo saves resurrecting deleted state

Ordinary solo writes previously could persist after their earlier authorization read even if permanent project deletion had finished. All solo persistence now runs in a transaction and writes an internal `Project.canvasWriteRevision` fence before writing its `CanvasDoc` with the existing revision CAS. If deletion wins, the project match is absent and the save rejects; if the save wins, deletion conflicts/retries and reclassifies. Activity timestamps stay unchanged by this fence.

The C1 entitlement-gate condition remains unchanged: only additions above the existing layer floor need that gate. A first implementation advanced the entitlement gate on every save; an unchanged regression caught it, and the independent project fence replaced it. Existing entitlement assertions and performance thresholds were preserved. The new field is a conflict nonce, not the canvas state revision or a quota. Missing legacy values increment from zero; no backfill/index change is needed. This adds a project write/transaction to ordinary solo saves; production cost has not been benchmarked or approved as a capacity budget.

**FIXED — stale activity upserts:** project opens use that same project fence and upsert their activity inside the transaction. A deterministic test pauses an already-authorized parent read, purges the project, then resumes the stale request. It now rejects instead of recreating `ProjectOpen`. Concurrent first opens serialize on the parent rather than retrying a duplicate-key operation inside an already-aborted transaction. Opens also incur a transaction/project write, with timestamps unchanged.

### FIXED — interrupted permanent deletion without retry evidence

Explicit purge, automatic deletion and account-owned project deletion share the same service. In one transaction it takes the owner gate, checks policy/identity, removes the project, releases an active quota slot once and upserts a `jobs` intent keyed `project-delete:<ObjectId>`. After commit, idempotent cleanup removes opens, both canvas storage forms, legacy project live rows, current room participant canvas pointers and thumbnail files. Historical game entries remain historical references; no other user's room or artwork is deleted.

Strict permanent file cleanup propagates failures instead of swallowing them. File IDs are added to the durable intent before file deletion: the installed MongoDB driver deletes GridFS metadata before chunks, so a failure between those commands otherwise makes chunks undiscoverable by project metadata. Retry uses the recorded IDs; the driver's idempotent delete still removes chunks when metadata is absent. The regression exercises actual local GridFS metadata/chunks at that partial-failure boundary.

The intent remains until related cleanup succeeds. Maintenance drains intents with indexed `_id` keyset pages, including intents left by earlier interrupted requests. Retry refuses to process an intent while its project still exists. For existing known targets, concurrent/repeated cleanup is safe because IDs are never reassigned through the API, deletes are idempotent and fenced canvas/activity writers cannot revive the deleted project. Late uploads are a separate unresolved case below. This is eventual related-data cleanup, not a cross-GridFS atomic transaction. A failed request may already have removed its project; the durable intent is the recovery evidence.

The existing `jobs` collection/schema and its `_id` index are reused; no collection/index migration or production command was run. Intents record the owning room ID, so pointer cleanup targets that room's indexed `_id` rather than scanning all rooms. This only records deletions performed by the new code. It does not infer or repair historical orphan rows, files or earlier blank copies. Deployment collection availability/permissions and production MongoDB version/sharding remain unverified; no live check was made.

### FIXED — trash starvation and lease release

Trash processing uses a sorted ObjectId cursor and advances past every page, including retained or failed items. A protected first page no longer starves later eligible trash. Every pass remains deadline/batch bound without inventing a retention limit. Permanent-cleanup intents use a separate keyset cursor for the same reason.

Maintenance releases its lease only if `leaseUntil` still equals the value it acquired, so an old runner cannot clear a successor's lease. The existing ten-minute lease and four-minute default work budget remain unchanged. This does not turn the lease into a distributed transaction for all maintenance work or bound a single expensive history materialization.

### FIXED — account expiry refresh and late owned-resource race

Account deletion uses the durable project deletion path. It only refreshes hosted-room expiry for a strictly future BSON Date; expired, null/missing or malformed expiry is not extended. It leaves every room as before. Final account/provider/session removal is one owner-gated transaction: if a new owned project or live hosted room appeared after the initial scans, it rejects with retryable `503 BUSY`, preserving login for retry. The next attempt finishes that resource. A create that races after final user deletion fails its existing owner reservation. This is not a full fence for every previously authorized collaborator request on other people's canvases.

### FIXED — blank copies and quota leakage after copy failure

Preparing/counting the immutable source snapshot still precedes the destination transaction. Artwork writing now receives that transaction's session: quota reservation, project, artwork, drawing marker and open record commit or roll back together. Prepare errors and oversize copies reject rather than silently returning blank success; a false/failed writer aborts. No second source read replaces the counted bytes. Existing valid copies/API success shapes are unchanged; failures intentionally return errors. The optional store session parameter preserves internal compatibility; the production duplicate route always supplies the transaction through its canonical copier.

### FIXED — competing flush waiters and stale disconnect events

Flush waiters now recheck the in-flight promise in a loop. Previously two waiters could resume together, a new edit could arrive during the second request and the other waiter could launch a third request concurrently, replacing the lock. The regression holds requests open, introduces that edit deterministically, asserts at most one active request, and verifies each acknowledgement leaves later work pending. Applying all batches twice still gives exactly three drawing operations.

RoomConnection ignores events/errors from a closed or replaced EventSource, preventing an old queued removal/error from closing its replacement or changing presence. SSE handles an already-aborted request before scheduling timers/presence. A deferred presence join releases its late handle when the stream is already closed. Presence leave calls coalesce; removal/publish failures can be retried, and closed handles never renew. Removal is scoped to one connection key; another connection of the same user remains online. Redis Pub/Sub remains at-most-once, with TTL/reconnect as the fallback, not guaranteed event delivery during outage.

## Remaining scope limits

- **PARTIALLY FIXED — history retention:** valid and uncertain content remains protected, and trash/cleanup progress is improved. Tombstone/unknown histories can still grow indefinitely and trigger expensive repeated attempts. No history cap, automatic destructive repair or new resource budget was invented. F6 production aggregate budgets remain **NOT VERIFIED**.
- **PARTIALLY FIXED — orphan prevention:** new deletions have durable retries and stale saves are rejected. Historical orphan discovery/backfill, ownerless projects, late thumbnail uploads whose own cleanup also fails, and historical room/game references need a separately reviewed reconciliation policy. No production inspection or cleanup was authorized.
- **PARTIALLY FIXED — account concurrency:** late owned projects/hosted rooms are fenced. Previously authorized collaborator writes/joins/uploads may still race anonymization/revocation on other users' resources; a broader actor-deletion fence is not introduced here. Do not claim account deletion is globally atomic.
- **PARTIALLY FIXED — offline durability:** ordinary failed-save/reload/reconnect and competing acknowledgements are covered. The current localStorage unsent bit is shared across tabs; delete-only diffs and cross-tab acknowledgements lack a durable per-batch ledger/complete adversarial coverage. Repeated delivery is Yjs-idempotent artwork, not exactly-once `CanvasUpdate` rows. Hanging network/dispose behavior is not given an arbitrary timeout.
- **NOT VERIFIED — long-running/multi-instance failure envelopes:** real single-replica-set transactions and Redis tests are local evidence, not multi-region/production equivalents. Long IndexedDB/socket/SSE soaks, arbitrary interruptions, failed GridFS deletes during in-flight uploads, CI distributions and production admission limits remain open.
- **BLOCKED — historical repair and production sign-off:** no data repair/migration, deployment or production investigation occurred. Do not infer readiness from finite local test counts. This record does not close F3/F4 or claim **C2 COMPLETE**.

## Validation evidence

Environment: existing macOS arm64/Apple M2, Node 26.13.1, Vitest 5.1.2, MongoDB 8.3.16/WiredTiger isolated replica sets and throw-away local Redis. These are real MongoDB transactions/GridFS commands, not mocked persistence. Fake transports/streams are labelled below. Local build guards point database access at unused `127.0.0.1:1`; browser setup replaces it with its own isolated test database. No production endpoints/databases or existing user databases were used.

Commands and results are retained in `/tmp/drawtogether-c2-lifecycle/runs.jsonl` and per-run `.log` files. Subsets/repetitions overlap; do not sum them as unique tests. All final checks passed with exit code 0:

| Run / exact command | Observed result | Seconds |
| --- | --- | --- |
| `npm run test` | Web 591, engine 323, realtime 32 passed (before the last two web regressions) | 73.8 |
| `npm run test -w web && npm run typecheck && npm run lint && npm run format:check` | Web 593/59 files, all package typechecks, lint and formatting passed | 46.9 |
| Same final web/quality checks followed by guarded `npm run build` | Web 593/59 files passed again; all quality checks and 32/32 page generation passed after the indexed room lookup change | 74.8 |
| `npm run test:e2e -w web -- e2e/lifecycle-durability.spec.ts e2e/workspace.spec.ts e2e/rooms.spec.ts e2e/canvases.spec.ts e2e/engine-doc.spec.ts` | Final repeat: 42 passed, 0 failed, 0 skipped; Chromium UI/room tests plus real IndexedDB document tests on Chromium/Firefox/WebKit | 205.5 |
| `npm run test:e2e -w web -- e2e/canvases.spec.ts e2e/lifecycle-durability.spec.ts --project=chromium --grep "delete with confirmation\|failed remote saves"` | 2 passed on the final rebuilt bundle, 0 failed/skipped | 22.0 |
| `E2E_REALTIME=1 npm run test:e2e -w web -- e2e/live-handoff.spec.ts --project=chromium --grep "with the realtime service on"` | 1 passed on the final rebuilt bundle and local realtime service, 0 failed/skipped | 13.3 |

Guarded build command:

```sh
NEXT_TELEMETRY_DISABLED=1 MONGODB_URI=mongodb://127.0.0.1:1/drawtogether_build_guard MONGODB_DB=drawtogether_build_guard REDIS_URL= REALTIME_URL=ws://localhost:3299 npm run build
```

Earlier focused commands (also recorded, including failures):

| Exact test selection after `npm run test -w web --` | Result | Seconds |
| --- | --- | --- |
| `test/lifecycle-integrity.test.ts test/maintenance.test.ts test/project-service.test.ts test/delete-account-api.test.ts test/canvas-store.test.ts test/canvas-sync.test.ts` | Initially 99 passed/2 failed; corrected below | 16.0 |
| Above plus `test/realtime.test.ts test/connection-lifecycle.test.ts` | 114 passed/0 failed | 16.6 |
| `test/lifecycle-integrity.test.ts test/canvas-store.test.ts test/project-service.test.ts test/canvas-sync.test.ts` | 78 passed/0 failed | 11.0 |
| `test/lifecycle-integrity.test.ts test/canvas-sync.test.ts test/realtime.test.ts test/connection-lifecycle.test.ts test/stream-lifecycle.test.ts` | 38 passed/0 failed | 9.5 |
| `test/lifecycle-integrity.test.ts test/project-service.test.ts` | 38 passed/0 failed, including the new stale-open case | 10.8 |
| `test/lifecycle-integrity.test.ts` | 15 passed/0 failed, including actual GridFS partial failure | 4.9 |

Additional intermediate full web run passed 592 tests in 28.9 s before adding the GridFS regression. Intermediate typecheck/lint passed in 26.3 s; typecheck/lint/format passed in 27.1 s. Intermediate guarded builds passed in 13.1 and 8.7 s. Final engine/realtime source is byte-identical to the source tested by the full `npm run test` entry above; those suites were not unnecessarily repeated for later web-only changes.

Failures were not hidden:

1. The first focused run failed the unchanged `canvas-store` assertion that below-floor solo saves do not advance the entitlement gate. Replaced universal entitlement gating with the project fence; the original assertion remains and passes. The other failure was a new fixture's `$in` query missing Mongoose `trusted()`, corrected without changing its assertion.
2. The first selected browser run had **41 passed/1 failed**, exit 1, in `canvases.spec.ts`'s permanent-deletion test. The trace showed its optimistic UI assertion completed while the DELETE response was still pending. Added an explicit wait for the matching `DELETE ?permanent=true` response and a new HTTP-204 assertion; the original database count must still equal zero. No sleep, weaker condition, skip, retry setting or performance-threshold change was introduced. Original failure trace/screenshot/context are preserved at `/tmp/drawtogether-c2-lifecycle/first-browser-artifacts`.

The 42-test browser repeat preceded only the final internal indexed room-pointer lookup refinement. Final web/quality/build checks cover that refinement, and the two focused browser cases plus WebSocket E2E then passed on the final rebuilt bundle. Some local validation processes overlapped; their durations are execution records, not performance benchmarks. No F6 timing/capacity claim is derived from them.

New regression coverage comprises 22 web tests and one browser test. The lifecycle file's 15 cases cover both append/delete orderings, stale solo save, stale activity upsert, repeat deletion/partial failure, missing GridFS metadata with remaining chunks, protected trash pagination, successor lease protection, expiry preservation, late owned project/room creation during account deletion, live room pointer removal, and three copy failure boundaries. Fake-client tests cover competing flush acknowledgements, duplicate update application, stale EventSource events/errors/retries and aborted/deferred-join SSE cleanup. Real Redis cases cover leave/publish failure retries and two connections of the same user. The browser case preserves actual IndexedDB artwork and the unsent marker through 503 responses/reload, then verifies reconnect acknowledgement and the same artwork in a fresh browser context.

Existing tests continue to cover exact 64-layer enforcement/grandfathering, malformed recovery, protected original row IDs/bytes, compaction/archive rollback and concurrency, solo repack, quota/restore behavior, authz and account deletion. No test was weakened or skipped. The complete rendering/performance browser suite was not rerun in this C2 task; its earlier F6 evidence remains historical. Node localStorage/module-type and Playwright color warnings remain recorded. No Yjs duplicate-import warning was seen in this task's collected logs; no log filtering was used. Formatting follows the existing policy, which excludes `docs`.

## Exact task inventory and final Git state

This task changed 17 paths; the first two retain their pre-existing F6 merge additions in separate hunks:

```text
apps/web/lib/drawing/canvas-sync.ts
apps/web/lib/sync/canvas-store.ts
apps/web/app/api/rooms/[id]/stream/route.ts
apps/web/e2e/canvases.spec.ts
apps/web/e2e/lifecycle-durability.spec.ts (new)
apps/web/lib/maintenance/run.ts
apps/web/lib/projects/service.ts
apps/web/lib/realtime/presence.ts
apps/web/lib/rooms/connection.ts
apps/web/lib/users/delete-account.ts
apps/web/models/Project.ts
apps/web/test/canvas-sync.test.ts
apps/web/test/realtime.test.ts
apps/web/test/connection-lifecycle.test.ts (new)
apps/web/test/lifecycle-integrity.test.ts (new)
apps/web/test/stream-lifecycle.test.ts (new)
docs/perf/C2_LIFECYCLE_INTEGRITY.md (new)
```

Complete final Git-visible inventory, including preserved F6 work: **16 modified tracked files, 15 untracked files**, nothing staged, `main` and HEAD `50605b957e5e817d30a1b8b8601ccba3e5a00bd9` unchanged:

```text
 M apps/web/app/api/rooms/[id]/stream/route.ts
 M apps/web/e2e/canvases.spec.ts
 M apps/web/lib/drawing/canvas-sync.ts
 M apps/web/lib/maintenance/run.ts
 M apps/web/lib/projects/service.ts
 M apps/web/lib/realtime/presence.ts
 M apps/web/lib/rooms/connection.ts
 M apps/web/lib/sync/canvas-store.ts
 M apps/web/lib/sync/codec.ts
 M apps/web/lib/users/delete-account.ts
 M apps/web/load/README.md
 M apps/web/models/Project.ts
 M apps/web/test/canvas-sync.test.ts
 M apps/web/test/realtime.test.ts
 M packages/engine/src/doc/index.ts
 M packages/engine/src/doc/store.ts
?? apps/web/e2e/f6-memory.spec.ts
?? apps/web/e2e/lifecycle-durability.spec.ts
?? apps/web/lib/sync/codec-work.ts
?? apps/web/load/f6-audit.load.ts
?? apps/web/load/f6-reference.config.mts
?? apps/web/test/codec-resources.test.ts
?? apps/web/test/connection-lifecycle.test.ts
?? apps/web/test/lifecycle-integrity.test.ts
?? apps/web/test/stream-lifecycle.test.ts
?? docs/perf/C2_LIFECYCLE_INTEGRITY.md
?? docs/perf/F6_AUDIT.md
?? docs/perf/F6_IMPLEMENTATION.md
?? packages/engine/src/doc/updates.ts
?? packages/engine/test/doc-lifecycle.test.ts
?? packages/engine/test/updates.test.ts
```

Fourteen original F6 files remain byte-identical, and both shared files retain the exact F6 merge import/call hunks. All 194 original external evidence files remain byte-identical; none are missing. Existing reports/measurements were not re-labelled as current C2 performance evidence. No unrelated Git-visible source path was modified. `git diff --check` passed. A private-key/cloud-key/payment-key/credential-URI pattern scan found no hits; manual review found synthetic test identities only. No package, lockfile, environment, billing, deployment configuration or database index file changed. Standard generated caches/build/test output were refreshed by their tools; no generated artifacts were manually deleted or reverted.

**Production assessment: BLOCKED / NOT VERIFIED. C2 is PARTIALLY FIXED, not C2 COMPLETE.** The verified local defects above are fixed and regression-tested, but the stated remaining lifecycle/protocol/resource gaps still require evidence-backed design or separately authorized investigation. No staging, commit, push, deployment, production access, destructive migration or user-data cleanup was performed.
