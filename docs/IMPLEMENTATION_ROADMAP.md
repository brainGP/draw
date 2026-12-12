# 8. Implementation Roadmap

Related: [Overview](PROJECT_OVERVIEW.md) · [Decisions](TECHNICAL_DECISIONS.md)

Estimates assume **one full-time senior developer**. They are ranges, not commitments. The engine phases (3–5) carry the most uncertainty. Each phase ends with working, tested features, not mockups, and an update to the status table in [PROJECT_OVERVIEW §1.5](PROJECT_OVERVIEW.md#15-implemented-vs-planned).

| Phase                                     | Weeks (1 dev) | Cumulative |
| ----------------------------------------- | ------------- | ---------- |
| P1 Foundation & auth                      | 1–1.5         | 1.5        |
| P2 Lobby & projects                       | 1–1.5         | 3          |
| P3 Rendering engine                       | 2.5–3         | 6          |
| P4 Brushes & pressure                     | 2.5–3         | 9          |
| P5 Shapes, selection, fill, layers, color | 3–3.5         | 12.5       |
| P6 Save/load & export                     | 1.5–2         | 14.5       |
| P7 Realtime collaboration                 | 2.5–3         | 17.5       |
| P8 Responsive tablet/mobile               | 1.5–2         | 19.5       |
| P9 Security, perf, testing                | 1.5–2         | 21.5       |
| P10 Deployment readiness                  | 1             | 22.5       |

Total: about **22–26 weeks** for one developer. Phases 7 and 8 could overlap with a second developer.

> Ordering note: the document model is Yjs-based from Phase 3. Collaboration in Phase 7 is then "connect the provider and add server policy" rather than a rewrite. Local undo uses `Y.UndoManager` from day one.

---

### Phase 1: Foundation & authentication (1–1.5 wk)

**Scope:** the pnpm monorepo, TypeScript strict, ESLint and Prettier, Tailwind + Radix, the Vitest and Playwright setup, and CI (typecheck, lint, test, gitleaks). Next.js app shell. `lib/db.ts` (cached Mongoose connection). Auth.js with Google and database sessions. The `proxy.ts` guard, `/login`, the avatar menu, sign-out, `/settings` (profile). `apiFetch` + `withRoute` error handling. `.env.example`.
**Exit:**

- Sign in, refresh the page and stay signed in; sign out.
- Protected routes redirect.
- A session is visible in Mongo.
- CI is green.

**Tests:** route-guard E2E (with a mocked OAuth provider in test mode), `apiFetch` retry/error unit tests.

**Status: ✅ implemented.** The Google round-trip and Atlas are unverified until credentials are provided. CI is deferred (see Phase 2).

### Phase 2: Lobby & project management (1–1.5 wk)

**Scope:**

- Project, Membership and User.projectCount models.
- CRUD, duplicate (metadata only for now), soft delete plus Recently deleted.
- Search, sort, grid/list views, the 100 cap enforced in a transaction.
- Placeholder thumbnails.
- TanStack Query with optimistic rename and delete.

**Exit:** every lobby action works against a real DB, and the 101st create is refused with a clear message.
**Tests:** API integration (`mongodb-memory-server`), authz unit tests, lobby E2E.

**Status: ✅ implemented (pending your review).**

- Done:
  - The Project model with embedded collaborators (instead of a Membership collection; the reason is in DATABASE_DESIGN §3.2).
  - The `User.projectCount` limit in a transaction.
  - Every CRUD route plus rename, duplicate, restore, delete forever, open, thumbnails and quota.
  - The full lobby UI and the New canvas dialog.
  - The placeholder workspace.
  - Playwright end-to-end tests (lobby workflows plus 4 responsive viewports) against the production build on an in-memory replica set.
- Duplicate copies metadata and the thumbnail; artwork copying comes with Phase 6.
- Partial:
  - Thumbnails show only the background until Phase 3.
  - Collaborators can't be managed from the UI yet (Phase 7).
- Not done:
  - CI: there is no remote repository; every check runs locally through `npm run check` and `npm run test:e2e`.
  - The 30-day trash purge job (Phase 9).
- Blocked: Atlas and real Google OAuth, until `.env.local` is provided.

### Phase 3: Canvas rendering engine (2.5–3 wk)

> **Revised plan (approved 2026-12-12):** see [PHASE_3_IMPLEMENTATION_PLAN](PHASE_3_IMPLEMENTATION_PLAN.md). Recommended Option A moves pressure input, 4 brushes + eraser, basic layers and the eyedropper into Phase 3. Its estimate is about 4–5 weeks.

**Scope:**

- The `packages/engine` skeleton, a WebGL2 context, the tile cache and the compositor.
- Camera (wheel/pinch zoom, pan, rotate, fit, reset), HiDPI, grid overlay, background.
- Y.Doc document model (local only, plus `y-indexeddb`).
- A basic round brush with a stroke buffer, op commit and replay, and UndoManager.
- WebGL context-loss handling.
- A perf harness page.

**Exit:**

- Draw with the mouse at 60 fps on a 4096² canvas; undo and redo work.
- Reload restores from IndexedDB.
- Golden tests run in CI.

### Phase 4: Brush system & pressure sensitivity (2.5–3 wk)

**Scope:**

- Pointer Events with coalesced and predicted events, pen/mouse/touch routing and palm rejection.
- Pressure LUT and curve editor, tilt and twist.
- Smoothing and both stabilizer modes, spacing, jitter with the seeded PRNG.
- All 10 presets plus custom presets (synced to the server), the brush panel, the eraser.
- Unreliable-pressure detection and the pressure calibration screen.

**Exit:**

- On real tablets (Wacom, iPad Pencil), a light touch draws thin, light lines and pressure scales smoothly.
- Mouse strokes are constant pressure.
- Brush goldens pass.

**Tests:** determinism (identical dab streams from the same input), encoder round-trip, golden images per preset.

### Phase 5: Shapes, selection, fill, layers & color (3–3.5 wk)

**Scope:**

- The full layers panel: add, delete, rename, reorder, visibility, opacity, lock, merge, duplicate, blend.
- Shape tools, text tool (bundled fonts), eyedropper, fill in a worker (patches stored locally for now).
- Selection (rectangle, ellipse, lasso), move, transform.
- The full color picker (wheel, SV, HEX/RGB/HSL, FG/BG, recent colors, palettes).
- Keyboard shortcuts.

**Exit:** every tool in brief §5 is functional and undoable, and every layer operation is undoable.

### Phase 6: Save/load & export (1.5–2 wk)

**Scope:**

- The realtime server in _single-user mode_: Hocuspocus with persistence to canvasdocs (zstd), using the ticket auth flow.
- GridFS buckets and `/api/files`.
- Patch upload, thumbnails, the save status indicator, manual save, snapshots and version history, restore.
- Export to PNG and JPG (1×/2×/4×) and SVG (with disclosure).
- Duplicate copies the canvasdoc.
- Compaction and checkpoints (behind a flag).

**Exit:**

- Close the tab, reopen on another device, and the artwork is identical.
- Simulating a server crash loses no committed strokes.
- Exports open correctly in external apps.

### Phase 7: Real-time collaboration (2.5–3 wk)

**Scope:**

- Invites (hashed tokens) and the share dialog, roles, the revalidation endpoint.
- Awareness: cursors, presence, live strokes.
- Multi-user conflict rules (§5.5), offline and reconnect UX, room limits.

**Exit:**

- Two to five browsers draw simultaneously and see each other's strokes in ≤ 150 ms (same region).
- Undo is per user.
- An offline edit merges on reconnect.
- A viewer can't write (verified at the protocol level).

**Tests:** property-based convergence, two-context E2E, a load script baseline.

### Phase 8: Responsive tablet & mobile (1.5–2 wk)

**Scope:** the tablet popover panels, mobile bottom dock and sheets, radial menu, gesture polish, safe areas, iOS memory budget and tile eviction, the lobby on mobile.
**Exit:** the full task list (create, draw, layer, share, export) completes on an iPhone, an Android phone and an iPad, without desktop UI being shrunk.

### Phase 9: Security, performance & testing (1.5–2 wk)

**Scope:**

- CSP (report-only, then enforce), rate limits, upload re-encoding, the authz test matrix, the ZAP baseline.
- Perf tuning against the budgets (§4.11), bundle analysis, accessibility pass (axe), cross-browser and device matrix.
- GC and retention jobs.

**Exit:**

- Every budget in [Overview §1.4](PROJECT_OVERVIEW.md#14-success-metrics-targets) is met or the deviation is documented.
- No high or critical findings.

### Phase 10: Deployment & production readiness (1 wk, executed only with your approval)

**Scope:**

- Dockerfile for the realtime server, a staging environment, the Atlas M10 and backup policy, a weekly dump job.
- Health checks, structured logs and alerting.
- Runbooks: restore, rotate secrets, scale the realtime server.
- Vercel project and env configuration, a domain and TLS for `rt.`
- Production launch checklist.

**Exit:** staging passes the full E2E suite; a production deploy happens **only after your explicit approval**.

---

## Testing strategy (summary)

| Layer                | Tool                                   | Focus                                                     |
| -------------------- | -------------------------------------- | --------------------------------------------------------- |
| Unit                 | Vitest                                 | Engine math, encoders, authz, zod schemas, conflict rules |
| Golden render        | Playwright + SwiftShader               | Brush and tool output stability                           |
| API integration      | Vitest + mongodb-memory-server         | Every route × role                                        |
| Realtime integration | In-process Hocuspocus                  | Auth, limits, persistence round-trip                      |
| E2E                  | Playwright (multi-context)             | Lobby, drawing, collaboration, offline                    |
| Performance          | Perf harness + CI threshold; k6 for WS | Frame time, latency                                       |
| Manual               | Device matrix (engine §4.12)           | Real pressure hardware                                    |

Definition of done for each feature:

- It works end to end against real services.
- It has tests.
- It is accessible from the keyboard where applicable.
- It is listed in the status table.

## Risk register

| #   | Risk                                                                          | Likelihood | Impact | Mitigation                                                                                                            |
| --- | ----------------------------------------------------------------------------- | ---------- | ------ | --------------------------------------------------------------------------------------------------------------------- |
| R1  | The WebGL2 brush engine takes longer than estimated                           | High       | High   | Build the round brush first. Presets are parameter sets on 3 dab programs. Wet brushes come last and can be deferred. |
| R2  | Rendering differs slightly across GPUs and browsers                           | Medium     | Low    | Deterministic dab generation, golden-test tolerance, and checkpoints rendered by a single client.                     |
| R3  | Browser or OS pressure support is inconsistent (Linux, Firefox, some Android) | Medium     | Medium | Detection plus a user notice, the calibration screen, and the device matrix.                                          |
| R4  | Long histories slow down loading                                              | Medium     | Medium | Compaction and checkpoints, chunked replay.                                                                           |
| R5  | GridFS file serving is slow or expensive under load                           | Medium     | Medium | Immutable ETag caching, small thumbnails, a documented migration path to S3/R2.                                       |
| R6  | iOS Safari memory kills the tab on large canvases                             | Medium     | High   | Tile eviction, lower iOS budgets, an 8192 cap (lower on mobile: 4096 recommended).                                    |
| R7  | The stateful realtime server is a single point of failure                     | Medium     | Medium | IndexedDB offline buffer, fast restart with a flush on SIGTERM, the room-affinity scale plan.                         |
| R8  | Undo semantics in multiplayer confuse users                                   | Low        | Medium | Toasts explaining removed or restored layers, version history as a safety net.                                        |
| R9  | Fill or transform on stale pixels during concurrent edits                     | Medium     | Low    | Accepted and documented. A patch reflects what the user saw.                                                          |
| R10 | Yjs tombstone growth                                                          | Low        | Medium | Compaction re-encodes a fresh doc.                                                                                    |
