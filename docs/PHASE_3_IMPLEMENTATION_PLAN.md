# Phase 3 Implementation Plan: Drawing Engine Foundation

Related: [Engine](DRAWING_ENGINE_DESIGN.md) · [Document format](DRAWING_DOCUMENT_FORMAT.md) · [Rendering performance](RENDERING_PERFORMANCE.md) · [Workspace UX](DRAWING_WORKSPACE_UX.md) · [Roadmap](IMPLEMENTATION_ROADMAP.md)

> **Status (2026-12-12): M0–M2 complete; M3 implemented with open hardware items; M4, M5 and M7 implemented; M6 implemented except the worker render-host experiment; M8 hardening done for the single-user scope.** Still open, and not claimed: M2's "60 fps on T2" (needs the T2 reference device), M3's real-pen drawing and recorded-trace classification (needs pen hardware), M6's manual iPad and Android sessions, M6's worker render-host experiment (not run), and an automated axe audit (`@axe-core/playwright` isn't installed; no new dependency was added). The M2 tile-budget livelock found in M3 is fixed in M4 (progressive caches). Results: [perf/M0_SPIKE_RESULTS.md](perf/M0_SPIKE_RESULTS.md), [perf/M1_RESULTS.md](perf/M1_RESULTS.md), [perf/M2_RESULTS.md](perf/M2_RESULTS.md), [perf/M3_RESULTS.md](perf/M3_RESULTS.md), [perf/M4_RESULTS.md](perf/M4_RESULTS.md), [perf/M7_RESULTS.md](perf/M7_RESULTS.md).

## 1. Decisions (approved 2026-12-12)

**Outcome:**
- **D1:** Option A.
- **D2:** `yjs` and `y-indexeddb` only.
- **D3:** local-only persistence in Phase 3.
- **D4:** F1, F2, F3 and F4 are fixed before Phase 3, together with F7 and the D5 duplicate change.
- **D5:** approved in this form: until Phase 6, duplicate **never** copies the thumbnail. The copy starts with no thumbnail, so the lobby shows its background preview; its first open in the workspace generates a background thumbnail.

The table below records the original proposal.

| # | Decision | Recommendation | Alternative |
|---|---|---|---|
| D1 | **Phase 3 scope** (§3) | **Option A:** the engine foundation plus a usable painting core: pressure input, 4 brushes + eraser, basic color picker, basic layers, zoom/pan, undo/redo, local save. Shapes, fill, selection/transform, text and the full color picker follow in Phase 4/5 as already planned. About 4–5 weeks. | **Option B:** all 16 capabilities in Phase 3. About 8–10 weeks, with one very large review at the end. |
| D2 | Runtime dependencies | Add **`yjs`** and **`y-indexeddb`** (both were already chosen in ADR-003). **Nothing else:** no state library, no math library, no rendering library. | Defer Yjs and use our own op log. That means a rewrite in Phase 7, so it's not recommended. |
| D3 | Where artwork is saved in Phase 3 | **This device only** (IndexedDB), clearly labelled "Saved on this device". Server save stays in Phase 6 as planned. | Pull a minimal server save into Phase 3, adding about 1.5 weeks plus the realtime server. |
| D4 | Phase 2 fixes (§2) | Fix the **P1 items before Phase 3 starts**, as a short `fix(phase-2)` commit. Fold the P2 items into Phase 3 milestones. | Defer them all. |
| D5 | Duplicate while artwork is local-only | Until Phase 6, duplicating **doesn't copy the thumbnail**, and once drawing exists the dialog says "Artwork isn't copied yet". This avoids a copy whose thumbnail shows art it doesn't contain. | Copy the local document client-side when duplicating on the same device. It's fragile, so not recommended. |

## 2. Phase 2 review: findings

**Review method:**
- Read every Phase 2 source file: model, service, authorization, routes, storage, client hooks, lobby and workspace components.
- Re-checked the tests, the git history and the working tree.
- Reviewed the Phase 2 screenshots.
- **Probed three suspected bugs** with throwaway tests run from the scratchpad against an in-memory MongoDB. No repository files were changed by the probes.

Repository state:
- The working tree is clean apart from these planning docs.
- 4 commits; there is no remote.
- Only `.env.example` is tracked, and no secrets are in history.
- Tests at review time: 100 unit/API, 11 E2E and 26 smoke checks, all passing.

**Update (2026-12-12):** F1, F2, F3, F4, F5 (through F4's byte counter), F7 and D5 are **fixed** in the `fix: harden project storage and activity tracking` commit, with regression tests. The `opened`-index part of F12 is resolved by F2 (that index was removed); its "Shared with me" part remains. The other findings remain open as listed.

**Severity:** P1 = fix before Phase 3; P2 = fix during Phase 3; P3 = track. "Confirmed" means reproduced by a probe; "Code review" means found by reading the code, not executed.

| # | Sev | Area | Finding | Evidence | Fix |
|---|---|---|---|---|---|
| F1 | **P1** | GridFS / thumbnails | **Concurrent thumbnail uploads leak GridFS files.** `setThumbnail` reads the old file id, stores the new file, sets it unconditionally and deletes the *old* id, so the losing uploads' files are orphaned. If the project is purged mid-upload, `updated!` is null, so the request returns a 500 and leaves an orphan. Phase 3 makes thumbnail uploads periodic, which makes this frequent. | **Confirmed:** 5 parallel uploads → 5 files, 1 referenced | Compare-and-set (`{_id, thumbnailFileId: old}`). On a mismatch, delete *our* new file; handle the null update; add an orphan sweep by `metadata.projectId`. |
| F2 | **P1** | Data model | **`lastOpenedAt` is per project, not per user.** When a collaborator (even a viewer) opens a shared canvas, it reorders the *owner's* "Recently opened" strip, and every viewer's open is a write to the owner's document. This gets worse in Phase 7. | **Confirmed:** a viewer's open changed the owner's `lastOpenedAt` | Track opens per user: a small `projectopens` collection `{userId, projectId, openedAt}` with a unique `(userId, projectId)` index and a TTL or a cap; the Recent strip queries it. The project-level `lastOpenedAt` is dropped. |
| F3 | P2 | API | **A tampered-but-well-formed cursor returns 500.** A cursor whose `v` doesn't match the sort type (a string on a date sort) causes a Mongoose `CastError`, which falls through to the generic 500. | **Confirmed:** `CastError` | Validate `v` against the sort field type in `decodeCursor`; map `CastError` to 400 in `withRoute`. |
| F4 | **P1** | Security (DoS) | **Unbounded request bodies when `Content-Length` is absent.** The thumbnail `PUT` calls `req.arrayBuffer()` and `readJson` calls `req.text()` *before* their size checks. A chunked upload without `Content-Length` is fully buffered in memory. It requires a signed-in user, but any user qualifies. Phase 6 adds blob uploads up to 8 MiB on the same pattern. | Code review | A streaming reader that counts bytes and aborts past the limit (`readLimited(req, max)`), used by both helpers. |
| F5 | P3 | Validation | `readJson` compares `text.length` (UTF-16 units) with a byte limit, so multibyte text can exceed the byte limit. | Code review | Covered by F4's byte-counting reader. |
| F6 | P3 | Security (deploy) | The CSRF origin check trusts `x-forwarded-host`. That's correct only behind a proxy that overwrites the header (Vercel does). | Code review | Document it in the deployment checklist; optionally pin the allowed origin from `AUTH_URL`. |
| F7 | P2 | Privacy | Collaborators can still fetch the thumbnail of a project the owner moved to the trash (`openThumbnail` uses `allowDeleted` for every role). | Code review | Allow deleted projects only for the owner. |
| F8 | P2 | Phase 3 debt | **The canvas size and background can be changed through `PATCH`** directly in Mongo. Once a drawing document exists, its `meta` would silently disagree with the project. | Code review + format §8 | Phase 3 returns 409 for size and background changes on projects that have drawing data (`hasDocument` flag). Phase 6 turns them into document operations. |
| F9 | P2 | Phase 3 debt | **Duplicate and purge don't know about drawing data.** Duplicate copies the thumbnail but not the artwork. Purge can't delete local IndexedDB copies. | Code review | D5; the client deletes `dt-doc:<id>` when it sees a purge. Phase 6 handles server-side copy and cascade. |
| F10 | P2 | Phase 3 debt | The Phase 2 placeholder thumbnail generator (background-only) in `workspace-shell.tsx` would race, and could overwrite, the engine's real thumbnails. | Code review | Remove it when the engine thumbnail pipeline lands (M7). |
| F11 | P3 | Performance | `listProjects` calls `getQuota` on every page, so the lobby makes 2 list requests plus 1 quota request on load: 3 extra user reads. | Code review | Return quota only on the first page, or drop it from the list response. |
| F12 | P3 | Indexes | The `opened` sort index lacks the `_id` tie-breaker. "Shared with me" has no index for the name and created sorts (an in-memory sort, bounded). | Code review | Add `_id` to the index; leave the rest until shared volumes grow (with F2, the Recent strip moves off this index anyway). |
| F13 | P3 | Client | Optimistic mutations don't call `cancelQueries` before patching the cache, so an in-flight refetch can briefly undo an optimistic rename or delete. | Code review | `await qc.cancelQueries({queryKey: ['projects','list']})` in `onMutate`. |
| F14 | P3 | Security | There's no CSP yet (planned for Phase 9). Phase 3 adds module workers, so the future CSP needs `worker-src 'self'`. Don't introduce `blob:` workers. | Code review | Note in SECURITY_PLAN when Phase 9 starts; Phase 3 uses `new Worker(new URL(...), {type:'module'})` only. |
| F15 | P3 | Operations | There's no repair job for `users.projectCount` drift (for example after manual database edits). There's no rate limit on thumbnail `PUT` or on `open`. | Code review | A read-only drift report script now; repair and rate limits in Phase 9. |
| F16 | P2 | Tests | Gaps: F1–F4 aren't covered. E2E runs only on Chromium. There's no test that collaborators can't see the owner's trash. | Review | Add regression tests with the fixes. Add Playwright WebKit and Firefox projects for the workspace smoke tests in Phase 3. |

**Status after M0 (2026-12-12): open findings and the milestone each must be resolved by.** None blocks M0.

| Finding | Blocks | Note |
|---|---|---|
| F6 | Phase 10 (deployment) | Deployment checklist item; unaffected by Phase 3. |
| F8 | **Server side done in M1; workspace wiring in M5** | Option (a) approved. `projects.drawingStartedAt` + `POST /api/projects/[id]/drawing-started` (owner/editor, no body, atomic, idempotent). `PATCH` returns 409 `CANVAS_LOCKED` for size/background once set; duplicates don't copy it. The client notifier (`lib/drawing/drawing-started.ts`) fires after the first *confirmed* local save of artwork, retries, and catches up on open. It's exercised by `/dev/doc` today; the M5 workspace must call `syncDrawingStarted` when it opens a document. **Done in M5** (`components/workspace/workspace-shell.tsx`). |
| F9 | **Done (M7)** | Duplicate no longer copies thumbnails (D5). "Delete forever" deletes the canvas's `dt-doc:<id>` database in the browser that did it; sign-out offers to remove every local drawing. Other browsers keep their copies until they sign out (no server-side cascade before Phase 6). |
| F10 | **Done (M7)** | The placeholder generator is gone; thumbnails are rendered by the engine (`Renderer.snapshot(512)`). |
| F11, F13 | Not Phase 3 | Lobby efficiency and optimistic-update polish; can be done any time. Re-checked for M2: neither touches the renderer, so both stay open. |
| F12 | Not Phase 3 | Only the “Shared with me” index part remains. Re-checked for M2: not affected. |
| F14 | Phase 9 | M0 confirmed same-origin module workers only (no `blob:`). The future CSP needs `worker-src 'self'`. |
| F15 | Phase 9 | Drift report, repair and rate limits. |
| F16 | **M5 (workspace E2E)** | The F1–F4 and trash-privacy test gaps are closed. In M1 the Playwright 1.66 Firefox (162.0) and WebKit (27.2) builds were installed (approved), and the engine probe and document specs run on them. M2 added the renderer spec (reference, context loss, eviction, HiDPI, zoom/pan timing) on all three. The full workspace E2E on all three engines remains M5. |
| F17 (new, M1) | **Resolved (owner-only)** | [SECURITY_PLAN §7.2](SECURITY_PLAN.md#72-authorization-matrix) said only the owner may change the background, but the Phase 2 `updateProject` let editors do it. Decision: owner-only. Fixed in the service layer: a new `changeBackground` action (owner only), and every field of a PATCH must be allowed, so mixed requests can't bypass it. F8 locking is unchanged and still atomic. Regression tests are in `apps/web/test/drawing-started.test.ts` ("F17"). Remaining note for Phase 4: the drawing document's `meta.background` is only written by `initialize` from the server record, and the engine has no setter for it. The realtime server must still refuse `meta` changes from non-owners, because it can't trust the client. |

**Checked with no issues found:**
- Ownership and authorization matrix (non-members get 404, insufficient roles get 403).
- NoSQL injection handling (`sanitizeFilter` + `trusted`).
- The 100-project limit under concurrency.
- Soft-delete slot accounting.
- Thumbnail serving headers (`nosniff`, sandbox CSP, ETag).
- No collaborator emails leak in DTOs.
- The responsive layouts at 4 viewports. In the mobile full-page screenshot the FAB appears over the search row; that is the screenshot capturing a *fixed* element. In a real viewport it sits at the bottom, so it's not a bug.

**Architecture fit for Phase 3:** good.
- Project metadata stays small and separate from artwork.
- GridFS sits behind the storage abstraction.
- The `/canvas/[id]` route already enforces access on the server.
- The weaknesses that matter for Phase 3 are F1, F2, F4, F8 and F9 above.
- The **original engine plan had 10 weaknesses**, fixed in [Engine §4.0](DRAWING_ENGINE_DESIGN.md#40-what-changed-in-revision-2-and-why). The most important are zoom-dependent replay (R2-1), oversized stroke buffers (R2-2), 8-bit banding (R2-3), brush duplication in ops (R2-4) and network-blocking fill commits (R2-5).

## 3. Scope

### Option A (recommended)
| In Phase 3 | Deferred (phase) |
|---|---|
| `packages/engine` workspace with the module layout in Engine §4.1 | Shapes (5), fill (5), selection, move and transform (5), text (5) |
| Capability detection (input + GPU) | Full color picker: palettes, HSL/RGB fields (5); Phase 3 has HSV wheel + SV + hex + recent |
| Pointer pipeline: coalesced and predicted events, pen/mouse/touch routing, palm rejection, pinch/pan gestures, **pressure, tilt, binary-pressure detection** | Pressure calibration screen, curve editor UI (4); Phase 3 uses the preset curves |
| Stroke pipeline: smoothing, lazy stabilizer, resampler, SMP1 codec | Window stabilizer, jitter UI, custom presets saved to server (4) |
| Brushes: **pencil, pen, marker, airbrush** + **eraser**; size, hardness, opacity, flow | Wet brushes (later) |
| WebGL2 renderer: atlas tiles, tiled RGBA16F/8 stroke buffer, below/above caches, mips, overlays, context loss | Blend modes other than normal (5) |
| **Layers:** add, delete (soft), rename, reorder, visibility, opacity, lock | Merge, duplicate layer, alpha lock, blend (5) |
| **Eyedropper** (async readback) | |
| Camera: zoom, pan, rotate, fit, HiDPI | Rulers, guides, grid snapping (5) |
| **Undo/redo:** UndoManager + pre-images + keyframes | |
| Yjs `DocStore`, zod schemas, interned brushes, blob store (IndexedDB) | Server persistence, versions, compaction (6) |
| Local save + crash recovery; clear local docs on sign-out | Export (6) |
| Engine thumbnails → existing thumbnail API | |
| Workspace UI: desktop, tablet and phone layouts with the panels above; presence placeholders | Real presence (7) |
| Perf HUD + harness, golden tests | Worker render host by default (only if M6 shows a win) |

The **document format is complete from day one**: all op kinds are specified and validated. Deferred tools only add *producers* of already-specified records, so nothing is rewritten later.

## 4. Repository changes (planned)
```
packages/engine/                  new npm workspace "@drawtogether/engine" (TS; runtime deps: yjs, y-indexeddb, used by doc/ only)
  src/{core,caps,input,stroke,brush,doc,render,history,tools,camera,raster,host,api}/
  src/render/shaders/*.glsl       imported as strings (no loader dependency; build step inlines them)
  test/                           Vitest unit tests (Node)
apps/web/
  components/workspace/           WorkspaceClient, layouts, panels (replaces the placeholder shell)
  app/(app)/canvas/[id]/page.tsx  unchanged server part; client part loads the engine dynamically
  app/(dev)/perf/                 perf harness (404 in production unless an env flag is set)
  e2e/workspace*.spec.ts          Playwright: golden, replay, context loss, layout tests
```
- `next.config.ts` gets `transpilePackages: ['@drawtogether/engine']`.
- Workers use `new Worker(new URL('./x.worker.ts', import.meta.url), { type: 'module' })`. **M0 verifies that Turbopack bundles this correctly** in dev and production.
- **No database changes in Phase 3**, apart from the P1 fixes F1 and F2 (F2 adds one collection), which need your approval (D4).

## 5. Milestones

| M | Deliverable | Exit criteria | Est. |
|---|---|---|---|
| **M0** | Spikes and scaffolding: engine workspace, Turbopack worker bundling, WebGL2 in Playwright headless (SwiftShader flags), shader string pipeline, capability probe page | Production build passes; a Playwright test renders a clear-color frame and reads it back; `caps` report recorded for the dev machine | 2–3 d |
| **M1** | Core + document: PRNG, LUT, SMP1 codec, brush hashing, zod schemas, Yjs `DocStore`, blob store, y-indexeddb persistence | Codec round-trip and size tests; one op = one undo step; reload restores the doc; unknown-op preservation test | 4 d |
| **M2** | Renderer core: GL state cache, atlas pages, tile cache, compositor with below/above caches, camera + HiDPI, background, context-loss recovery | Static generated doc renders; zoom/pan at 60 fps on T2 for 4096²×10 layers; forced context loss restores identical pixels | 5 d |
| **M3** | Input + stroke + dabs: InputRouter with capabilities, smoothing and stabilizer, resampler, dab shader, tiled stroke buffer, commit/merge, replay | Mouse and pen drawing; **live ≡ replay** bit-exact (golden); P2 and P3 met on the dev machine; pressure classification tests with recorded traces | 6 d |
| **M4** | Brushes + eraser + eyedropper + undo/redo tiers | 4 brush goldens + eraser; undo latest ≤ 30 ms; undo older ≤ 150 ms with 2k ops | 4 d |
| **M5** | Layers + workspace UI (desktop): top bar, rail, options bar, Color/Brush/Layers panels, shortcuts, save status, presence placeholders | Playwright workflows: draw → add layer → reorder → hide → undo; axe clean | 5 d |
| **M6** | Tablet and phone layouts, gestures, palm rejection; worker render host experiment | Layout tests at 375/820/1024/1280/1440; manual iPad + Android session recorded; worker host decision documented with numbers | 4 d |
| **M7** | Thumbnails from the engine, local-data cleanup on sign-out, F8/F9 guards, perf harness + HUD, large-canvas notices | Lobby shows real artwork thumbnails; sign-out clears local docs (E2E); perf report for T1/T2 in `docs/perf/` | 3 d |
| **M8** | Hardening + docs: device matrix pass, bug fixes, update docs and status tables | All checks green; status tables updated honestly | 2–3 d |

**Total: about 36–40 working days (Option A).** These are estimates, not commitments, and they'll be re-estimated after M0.

## 6. Testing strategy
- **Unit (Vitest, Node):**
  - codec, PRNG and LUT;
  - filters and resampler;
  - dab generator determinism;
  - brush hashing;
  - zod schemas and migrations;
  - DocStore semantics (undo scope, transactions, unknown ops);
  - blob store;
  - camera math;
  - pressure classifier on recorded traces;
  - flood fill (when it lands).
- **Convergence (Vitest):** two or three in-memory Yjs docs with randomized interleavings of op inserts, undo and layer edits must reach an identical state *and* identical render plans. That way the Phase 7 readiness is tested in Phase 3.
- **Golden rendering (Playwright Chromium headless):**
  - each brush at three pressures;
  - opacity vs flow;
  - eraser;
  - layer opacity and visibility;
  - zoom levels 25/100/400%;
  - HiDPI (`deviceScaleFactor` 2).
  
  The tolerance is 2/255 per channel, with ≤ 0.1% of pixels differing.
- **Equivalence:** live rendering vs reload-and-replay, bit-exact on the same machine.
- **Robustness:** forced `WEBGL_lose_context`; IndexedDB unavailable (simulated); quota errors; a `pointercancel` mid-stroke; a gesture interrupting a stroke.
- **E2E workflows (Playwright):** open a canvas, draw, undo/redo, layers, reload and see the artwork persist, viewer read-only, sign-out clears local data, thumbnail in the lobby. Run on Chromium, plus **WebKit and Firefox projects** for smoke coverage (their WebGL in headless mode is checked in M0).
- **Performance:** the harness with recorded traces and generated documents; CPU benchmarks gated in local CI scripts (±20%); GPU targets signed off on reference devices ([Perf §8.2](RENDERING_PERFORMANCE.md#82-reference-devices-and-tiers)).
- **Manual device matrix (recorded in `docs/perf/devices.md`):**
  | Device | Browsers | Checks |
  |---|---|---|
  | Wacom (Windows) | Chrome, Edge, Firefox | Real pressure/tilt (Windows Ink on/off), coalesced rate, latency feel |
  | Wacom (macOS) | Safari, Chrome | Pressure, tilt, hover |
  | iPad + Apple Pencil | Safari (hover and non-hover models) | Pressure, tilt/azimuth, hover, palm rejection, memory soak 30 min |
  | Android tablet + S Pen | Chrome | Pressure, palm rejection, gestures |
  | Surface Pen | Edge | Pressure, eraser end (`buttons` 32) |
  | Linux + Wacom | Firefox, Chrome | Expected binary-pressure path and notice |
  | Phone (iOS, Android) | Safari, Chrome | Finger drawing, sheets, safe areas |

## 7. Risks
| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| WebGL2 in headless CI is unavailable or unstable (SwiftShader flags) | Medium | Golden tests blocked | M0 spike; fall back to running goldens locally with a documented command |
| Turbopack worker bundling quirks | Medium | Worker host and raster workers | M0 spike; raster workers can temporarily run on the main thread in chunks |
| iOS memory kills | Medium | Lost session (the doc is safe in IndexedDB) | Tier budgets, soak test, eviction |
| Stylus inconsistency (Linux, Firefox/Windows Ink) | High | Weak pressure on some setups | Detection + an honest notice; never fake pressure |
| Local-only saving is misunderstood as cloud saving | Medium | User expectation | "Saved on this device" wording; Phase 6 server save |
| Scope creep toward Option B | Medium | Schedule | Deferred tools are documented; the format already supports them |
| Effort of the engine itself | High | Schedule | Milestone exits with demos; re-estimate after M0 and M3 |

## 8. Definition of done (Phase 3)
- Every in-scope item in §3 works on desktop Chrome, Safari and Firefox, and on iPad Safari, with tests.
- All checks pass: typecheck, lint, Prettier, unit, convergence, golden, E2E (Chromium + WebKit/Firefox smoke), build, auth smoke.
- Perf targets P1–P7, P10, P11, P13 and P14 are measured on T1/T2 and reported. Any target missed is listed honestly, with a plan.
- Docs updated: status tables, the engine docs' "implemented" markers, and the device matrix results.
- No new dependencies beyond D2. No database changes beyond approved fixes. No push or deploy.

## 9. Open questions
1. D1–D5 above.
2. Should finger drawing default to **on** for phones and **off** (navigation only) for tablets once a pen is seen, as designed in the [UX doc](DRAWING_WORKSPACE_UX.md#4-tablet-layout-stylus-first)?
3. Do you have the reference devices from [Perf §8.2](RENDERING_PERFORMANCE.md#82-reference-devices-and-tiers) (especially an iPad with Pencil and a Wacom on Windows) for sign-off, or should sign-off be limited to the devices you have?
