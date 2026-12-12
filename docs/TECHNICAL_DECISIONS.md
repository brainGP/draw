# 9. Technical Decisions (ADRs)

Related: [Architecture](SYSTEM_ARCHITECTURE.md) · [Roadmap](IMPLEMENTATION_ROADMAP.md)

Each record follows the same format: context → options → decision → consequences. The status of all of them is **Proposed**, pending your approval.

---

## ADR-001: Web framework, Next.js 16 (App Router)

**Context:** the app needs Google auth, a server-rendered lobby, a REST API, and a large client-only editor. You asked us to pick "Next.js or TanStack, whatever is best".

| Option                     | Pros                                                                                                                 | Cons                                                                                                                                |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| **Next.js 16**             | Mature Auth.js integration; route handlers; RSC for a fast lobby; you already use it (monita); first-class on Vercel | Heavier framework. RSC/cache semantics need care. Not suited to long-lived WebSockets (irrelevant, since we use a separate server). |
| TanStack Start             | Excellent type-safe routing and server functions; lighter mental model; integrates natively with TanStack Query      | Younger ecosystem. Auth integrations are less battle-tested. Fewer deployment recipes.                                              |
| Vite SPA + Express/Fastify | Simplest client; one Node server could also host WS                                                                  | You build routing, SSR (for the lobby) and auth glue yourself.                                                                      |

**Decision:** Next.js 16. The editor is a `ssr:false` client island, so the framework choice doesn't affect drawing performance. What decides it is auth maturity and your existing familiarity.
**Consequences:**

- TanStack **Query** is used inside Next for client data.
- The editor engine is framework-agnostic, which keeps a future move cheap.

## ADR-002: Rendering, custom WebGL2

| Option            | Pros                                                                                                         | Cons                                                                                                                                                               |
| ----------------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Canvas 2D         | Simple, universal, good text                                                                                 | Per-dab `drawImage` is CPU-bound. Large soft brushes at small spacing (thousands of dabs) drop frames. No custom blending, and flow/opacity semantics are awkward. |
| **WebGL2 custom** | Instanced dabs, custom shaders (hardness, grain, wet edges), FBO stroke buffers, tile textures, full control | More code. We must handle context loss and memory budgets.                                                                                                         |
| PixiJS            | A good 2D scene graph on WebGL                                                                               | Built for sprites and scenes, not paint accumulation. Its abstractions get in the way of stroke buffers and tiles. An extra dependency.                            |
| Fabric.js / Konva | Object and vector editing                                                                                    | Not raster painting engines                                                                                                                                        |
| WebGPU            | The future and fastest                                                                                       | Safari and iPadOS support is still maturing for our audience as of late 2026. Keep the `Renderer` interface open for it later.                                     |

**Decision:** custom WebGL2 behind a `Renderer` interface. Canvas2D is used only in workers for export and thumbnails.
**Consequences:**

- Largest engineering risk (R1).
- No Canvas2D fallback for the editor in the MVP. WebGL2 coverage is above 97% of current browsers.

## ADR-003: Realtime, Yjs + Hocuspocus

| Option                                       | Pros                                                                                                                                                                       | Cons                                                                                                                                                                       |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Yjs CRDT + Hocuspocus**                    | Proven merge and ordering; per-user UndoManager; awareness for presence and cursors; offline and IndexedDB; state-vector catch-up on reconnect; auth and persistence hooks | Tombstones grow (needs compaction). Binary updates are harder to inspect for validation, so a shadow-doc decode is needed.                                                 |
| Custom op log + server sequencer (Socket.IO) | Simple mental model; total order; easy validation                                                                                                                          | We would build reconnection catch-up, offline merge, per-user undo transforms and presence ourselves. Bug-prone.                                                           |
| Automerge                                    | A rich CRDT                                                                                                                                                                | Larger binary and slower for many small appends in JS. Smaller ecosystem for providers and awareness.                                                                      |
| Liveblocks / PartyKit / Firebase RTDB        | Managed and fast to start                                                                                                                                                  | Vendor lock-in, per-connection pricing, and data outside your MongoDB, which conflicts with the Mongo requirement. Firebase sends JSON, which makes stroke payloads heavy. |
| WebRTC mesh                                  | Low latency peer to peer                                                                                                                                                   | Still needs a server for persistence, auth and NAT fallback. Meshes scale poorly beyond 4–6 peers.                                                                         |

**Decision:** Yjs with a self-hosted Hocuspocus on a separate Node service, persisting to MongoDB.
**Consequences:** a stateful service to operate (R7), and compaction is required (R10).

## ADR-004: Authentication, Auth.js v5 (Google) with database sessions

| Option         | Pros                                                                                              | Cons                                                                                           |
| -------------- | ------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| **Auth.js v5** | Free and self-hosted; Google provider; MongoDB adapter; database sessions; built-in CSRF handling | Some v5 API churn                                                                              |
| Firebase Auth  | Easy Google sign-in                                                                               | A second backend; ID tokens must be verified in both apps; the session cookie needs extra work |
| Clerk          | Polished UI and multi-provider                                                                    | Paid at scale; vendor dependency; user data outside Mongo                                      |
| Better Auth    | Modern, type-safe, has a Mongo adapter                                                            | Newer; Auth.js is already familiar territory                                                   |

**Decision:** Auth.js v5, Google provider, **database** session strategy (httpOnly cookie).
**JWT vs database sessions:**

- Database sessions can be revoked instantly (by deleting the rows, e.g. on account removal).
- They cost one indexed lookup per request, which is acceptable.
- The cross-service WS problem is solved by short-lived tickets instead of sharing the session.

## ADR-005: Binary storage, GridFS

**Context:** you chose MongoDB GridFS only (no S3 or R2).

| Option     | Pros                                                                                                         | Cons                                                           |
| ---------- | ------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------- |
| **GridFS** | One system to operate, back up and secure; transactional-ish consistency with metadata; no extra credentials | Consumes database storage and IOPS; no CDN; backups get larger |
| S3 / R2    | Cheap, CDN, presigned URLs                                                                                   | A second system; consistency and GC across two stores          |

**Decision:** GridFS for thumbnails, patches, checkpoints and large doc states.
**Mitigations:**

- Immutable files with ETag and long private caching.
- Small thumbnails.
- Lossless WebP for patches.
- GC jobs.
- All access goes through an `lib/gridfs.ts` storage interface (`put/get/delete/stat`), so migrating to S3 or R2 later is a single adapter plus a copy script.

## ADR-006: Database & ODM, MongoDB Atlas + Mongoose

**Context:** the user requires MongoDB and Mongoose.
**Decision:** Mongoose 8 for app models (schemas, validation, `sanitizeFilter`), sharing the native client with the Auth.js adapter. It needs a replica set for transactions (Atlas provides one).
**Consequences:** zod remains the source of truth for API and WS validation. Mongoose schemas mirror it for persistence-level constraints.

## ADR-007: Document model, ops as the source of truth with raster caches

| Option                                                | Pros                                                                                      | Cons                                                                                                  |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| **Op records (strokes/shapes/patches) + tile caches** | Small sync payloads, per-op undo, SVG for vector ops, no flattening, deterministic replay | Replay cost (mitigated by checkpoints); raster ops need patches                                       |
| Raster tiles as truth (sync tile diffs)               | Simple rendering; exact pixels                                                            | Large payloads; conflicts at tile level; undo needs tile history; violates "don't send canvas images" |

**Decision:** op records plus checkpoint tiles.

## ADR-008: Compression

- Stroke samples: quantization + delta + zig-zag varint (custom, about 60 LOC; no dependency).
- Persisted Yjs state: **zstd** through `node:zlib` (built in on Node ≥ 22.15), with brotli as the fallback. Both are built in, so there's no native dependency.
- Uploads: `CompressionStream` (built into the browser).
- Images: WebP through `OffscreenCanvas.convertToBlob`, with server re-encode via `sharp` for safety. `sharp` is the one deliberate image dependency.

## ADR-009: Client state & data fetching

- **Zustand** for editor UI state (tiny, no providers, selectors avoid re-renders).
- **TanStack Query** for server state: caching, optimistic updates, retries handled together with our `apiFetch` policy.
- Rejected: Redux Toolkit (more boilerplate than needed) and React context for hot state (re-render storms).

## ADR-010: Realtime hosting

**Context:** you chose a separate Node WS server.
**Decision:** Docker image on EC2 (you have AWS experience) or Fly.io, behind a TLS proxy, as a single instance in the MVP. The web app stays on Vercel.
**Rejected:**

- Running WS in Vercel Functions: the long-lived, stateful room memory doesn't fit the per-invocation model.
- A Next.js custom server: it loses Vercel and couples the scaling of two different workloads.

## ADR-011: Monorepo tooling, pnpm workspaces

Plain pnpm workspaces with TypeScript project references. Turborepo is deferred until build times justify it, to avoid unnecessary dependencies.

## ADR-012: Canvas bounds, configurable rather than infinite

**Decision:** bounded artboards up to 8192² with resize. An infinite canvas is deferred: export, thumbnails, memory budgets and the mobile UX are all simpler with bounds. The tile architecture doesn't preclude adding it later.

## ADR-013: Drawing together on Vercel (SSE + MongoDB change streams), superseding ADR-010 for now

**Context (2026-12-12):** the user asked for drawing together with join codes (one shared canvas, side by side, timed relay game) and chose "Vercel + MongoDB" with no new packages and no separate server, and strokes visible _while_ they are drawn.
**Decision:**

- Room canvases are Yjs documents whose updates are stored in MongoDB (`canvasupdates`), sent with plain `fetch`, and fanned out to browsers over Server-Sent Events.
- Each server instance watches one MongoDB change stream, so writes on any instance reach every open room.
- Strokes in progress travel as short-lived `roomlive` documents (about 11 a second while drawing, deleted by TTL after 2 minutes).
- The relay clock is server state that advances when anyone asks after it runs out.
  **Rejected (for now):**
- Hocuspocus/y-websocket on EC2 or Fly (ADR-010): a second deployment and new packages, which the user declined.
- Polling only: no live strokes.
- Vercel KV/Redis pub-sub: a new service.
  **Trade-offs:**
- Every live slice is a database write, so very busy rooms want an Atlas M10+.
- SSE streams reconnect every ~4.5 minutes (function duration).
- Rate limits are per instance.

ADR-010 stays the path if rooms outgrow this.
