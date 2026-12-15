# 2. System Architecture

Related: [Database](DATABASE_DESIGN.md) · [Engine](DRAWING_ENGINE_DESIGN.md) · [Realtime](REALTIME_COLLABORATION_DESIGN.md) · [Security](SECURITY_PLAN.md)

## 2.1 System context

> **As built (2026-12-15).** The separate realtime server below was not built (see [Realtime §5.11](REALTIME_COLLABORATION_DESIGN.md)). What runs:
>
> ```mermaid
> flowchart LR
>   U[Browser] -->|HTTPS: pages, REST, SSE stream, live POSTs| W[apps/web<br/>Next.js on Vercel<br/>N instances]
>   W -->|durable: rooms, canvas updates, users, sessions<br/>+ change stream| M[(MongoDB Atlas)]
>   W -->|ephemeral: live strokes, presence<br/>Pub/Sub per room| R[(Upstash Redis<br/>TLS)]
>   W -->|OAuth| G[Google · Facebook · Apple]
> ```
>
> - Every instance is stateless: a room's people can be on any instance. Strokes in progress reach the others through the room's Redis channel; durable changes come through MongoDB.
> - Losing Redis pauses live previews and presence only; nothing durable depends on it. Design and measurements: [REDIS_ARCHITECTURE.md](REDIS_ARCHITECTURE.md), [PERFORMANCE.md](PERFORMANCE.md).
> - The plan below is kept for its reasoning.

```mermaid
flowchart LR
  U[User browser<br/>mouse · touch · stylus] -->|HTTPS: pages, REST, Auth.js| W[apps/web<br/>Next.js 16 on Vercel]
  U -->|WSS: Yjs sync + awareness| R[apps/realtime<br/>Node + Hocuspocus]
  W -->|OAuth 2.0 / OIDC| G[Google Identity]
  W -->|Mongoose| M[(MongoDB Atlas<br/>collections + GridFS)]
  R -->|Mongoose| M
  W -. mints 60s room ticket JWT .-> U
  U -. ticket .-> R
```

- **apps/web** handles pages, authentication, the REST API, project/permission management and GridFS file streaming. It is stateless and scales horizontally.
- **apps/realtime** is a stateful WebSocket server. It holds the in-memory Yjs doc for each active room, validates tickets and permissions, and persists to Mongo.
- **MongoDB Atlas** is the single data system: metadata, compressed Yjs state, and GridFS for all binaries (your decision; see [ADR-005](TECHNICAL_DECISIONS.md#adr-005-binary-storage-gridfs)).

## 2.2 Deployment (planned, not executed)

```mermaid
flowchart TB
  subgraph Vercel
    WEB[Next.js app<br/>Node runtime functions]
  end
  subgraph "EC2 / Fly.io (Docker)"
    LB[TLS proxy: Caddy/ALB<br/>wss://rt.example.com]
    RT1[realtime instance]
    LB --> RT1
  end
  subgraph Atlas
    RS[(Replica set M10+<br/>continuous backup)]
  end
  WEB --> RS
  RT1 --> RS
```

The MVP runs a **single realtime instance**. The scale-out path (room-affinity routing plus the Redis extension) is in [Realtime §5.9](REALTIME_COLLABORATION_DESIGN.md#59-scaling).

## 2.3 Monorepo layout

```
drawtogether/
├─ apps/
│  ├─ web/                      Next.js 16 App Router
│  │  ├─ app/
│  │  │  ├─ (marketing)/page.tsx           /
│  │  │  ├─ login/page.tsx
│  │  │  ├─ (app)/layout.tsx               auth-required shell
│  │  │  ├─ (app)/lobby/page.tsx
│  │  │  ├─ (app)/settings/page.tsx
│  │  │  ├─ (app)/canvas/[id]/page.tsx     server: permission check → <EditorClient/>
│  │  │  ├─ invite/[token]/page.tsx
│  │  │  └─ api/...                        route handlers (§2.4)
│  │  ├─ proxy.ts                          route guard (Next 16 middleware)
│  │  ├─ auth.ts                           Auth.js config
│  │  ├─ lib/ (db.ts, api-fetch.ts, authz.ts, gridfs.ts, rate-limit.ts, errors.ts)
│  │  ├─ models/                           Mongoose models
│  │  └─ components/ (lobby/, editor/, ui/)
│  └─ realtime/
│     └─ src/ (server.ts, auth.ts, persistence.ts, compaction.ts, limits.ts)
├─ packages/
│  ├─ engine/      framework-free: input, brushes, renderer, tools, doc bindings
│  └─ shared/      zod schemas, types, roles, op encoders, constants
└─ docs/
```

`packages/engine` has **no React dependency**. React mounts it and passes callbacks, which keeps the hot path out of React reconciliation and makes the engine unit-testable.

## 2.4 Routes

### Pages

| Route                         | Access                         | Purpose                                                                                        |
| ----------------------------- | ------------------------------ | ---------------------------------------------------------------------------------------------- |
| `/`                           | public                         | Landing page, "Sign in with Google"                                                            |
| `/login`                      | public                         | Sign-in page (redirects to `/lobby` if already signed in)                                      |
| `/lobby` ✅                   | auth                           | Project dashboard. `?view=shared\|trash` selects a view; `?new=1` opens the New canvas dialog. |
| `/canvas/[id]` ✅ placeholder | auth + membership              | Editor. Phase 2 shows a placeholder workspace; non-members get a 404 page.                     |
| `/invite/[token]`             | auth (redirects through login) | Accept an invite → membership → redirect to the canvas                                         |
| `/settings`                   | auth                           | Profile, pressure calibration, shortcuts, data export                                          |

### API (route handlers; every handler checks session + authz + zod input)

| Method & path                                         | Role                         | Purpose                                                                                                                                                                                                                                                                                                           |
| ----------------------------------------------------- | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET/POST /api/auth/*`                                | –                            | Auth.js                                                                                                                                                                                                                                                                                                           |
| `GET /api/projects?q=&sort=&scope=&limit=&cursor=` ✅ | member                       | List own and shared projects. Sorts: `updated\|created\|name\|opened`; scopes: `all\|owned\|shared\|trash`; signed keyset page token.                                                                                                                                                                             |
| `GET /api/projects/quota` ✅                          | user                         | `{ used, limit }`                                                                                                                                                                                                                                                                                                 |
| `POST /api/projects` ✅                               | user                         | Create (201). Enforces the 100 cap; returns 409 `PROJECT_LIMIT_REACHED` when full.                                                                                                                                                                                                                                |
| `GET /api/projects/[id]` ✅                           | member                       | Read                                                                                                                                                                                                                                                                                                              |
| `PATCH /api/projects/[id]` ✅                         | owner/editor                 | Name, description, background, dimensions. Resize and background are owner only (F17); every field in a request must be allowed, otherwise 403 and nothing is written. Size and background return 409 `CANVAS_LOCKED` once drawing has started (F8). Permission is checked first, so an editor gets 403, not 409. |
| `POST /api/projects/[id]/rename` ✅                   | owner/editor                 | Rename                                                                                                                                                                                                                                                                                                            |
| `DELETE /api/projects/[id]` ✅                        | owner                        | Soft delete (204). `?permanent=true` purges, only from the trash.                                                                                                                                                                                                                                                 |
| `POST /api/projects/[id]/restore` ✅                  | owner                        | Restore from the trash (needs a free slot)                                                                                                                                                                                                                                                                        |
| `POST /api/projects/[id]/duplicate` ✅                | member\*                     | Copy into your own projects (201; counts toward the cap). \*Collaborators only when `permissions.collaboratorsCanDuplicate` allows it.                                                                                                                                                                            |
| `POST /api/projects/[id]/open` ✅                     | member                       | Records _the caller's_ last open in `projectopens` (for their Recent strip). Never writes to the project.                                                                                                                                                                                                         |
| `POST /api/projects/[id]/drawing-started` ✅          | owner/editor                 | F8 (Phase 3 M1): records that a device saved artwork **locally**. No body accepted (413). Idempotent; returns `{ drawingStartedAt }`. Metadata only: no artwork reaches the server.                                                                                                                               |
| `GET /api/projects/[id]/thumbnail` ✅                 | member                       | Streams from GridFS with an ETag (304 support), `private, immutable`, `nosniff`, `CSP: sandbox`                                                                                                                                                                                                                   |
| `GET/PATCH/DELETE /api/projects/[id]/members`         | owner                        | Manage roles, remove members                                                                                                                                                                                                                                                                                      |
| `GET/POST/DELETE /api/projects/[id]/invites`          | owner                        | Create and revoke share links                                                                                                                                                                                                                                                                                     |
| `POST /api/invites/[token]/accept`                    | user                         | Join                                                                                                                                                                                                                                                                                                              |
| `POST /api/projects/[id]/ticket`                      | member                       | Mint a 60 s WS ticket `{sub, pid, role}`                                                                                                                                                                                                                                                                          |
| `PUT /api/projects/[id]/thumbnail` ✅                 | editor+                      | Upload a raw WebP/PNG body (≤ 256 KB; type checked by magic bytes)                                                                                                                                                                                                                                                |
| `POST /api/projects/[id]/patches`                     | editor+                      | Upload a fill/raster patch (≤ 8 MB) → fileId                                                                                                                                                                                                                                                                      |
| `GET /api/files/[fileId]`                             | member of the owning project | Stream from GridFS with ETag                                                                                                                                                                                                                                                                                      |
| `GET/POST /api/projects/[id]/snapshots`               | member / editor+             | List or create named versions                                                                                                                                                                                                                                                                                     |
| `POST /api/projects/[id]/snapshots/[sid]/restore`     | owner                        | Restore (as a new history state)                                                                                                                                                                                                                                                                                  |
| `GET/PUT /api/me/palettes`, `/api/me/brush-presets`   | user                         | Personal libraries                                                                                                                                                                                                                                                                                                |

## 2.5 Authentication & session flow

```mermaid
sequenceDiagram
  participant B as Browser
  participant W as Next.js (Auth.js)
  participant G as Google
  participant M as MongoDB
  B->>W: GET /api/auth/signin/google
  W->>G: redirect (PKCE + state)
  G->>B: consent → redirect with code
  B->>W: /api/auth/callback/google?code
  W->>G: exchange code, verify id_token
  W->>M: upsert user/account, create session
  W->>B: Set-Cookie __Secure-authjs.session-token (httpOnly, Secure, SameSite=Lax)
  B->>W: GET /lobby (cookie)
  W->>M: session lookup (cached per request)
  W->>B: lobby HTML (RSC)
```

### Realtime ticket flow

```mermaid
sequenceDiagram
  participant B as Browser
  participant W as Next.js
  participant R as Realtime
  B->>W: POST /api/projects/:id/ticket (cookie)
  W->>W: session + membership → role
  W->>B: {ticket: JWT(HS256, exp 60s, sub, pid, role, jti)}
  B->>R: WSS connect, token=ticket
  R->>R: verify signature/exp/pid; re-check membership in Mongo
  R-->>B: sync step 1/2 (read-only if role=viewer)
```

## 2.6 Component structure (web)

```
<EditorClient projectId role>             dynamic import, ssr:false
 ├─ <EditorProvider>                      creates Engine, Y.Doc, HocuspocusProvider, UndoManager
 ├─ <TopBar>       ProjectName · SaveStatus · PresenceAvatars · Share · Export · Undo/Redo
 ├─ <Toolbar>      tool buttons (from the tool registry)
 ├─ <ToolOptionsBar>  context settings for the active tool
 ├─ <CanvasViewport>  <canvas> owned by the engine; overlay for cursors and selection
 │   ├─ <RemoteCursors>
 │   └─ <SelectionOverlay>/<TransformHandles>/<TextEditorOverlay>
 ├─ <DockPanels>   (desktop) resizable, collapsible
 │   ├─ <ColorPanel>   Wheel · SVSquare · Inputs · FG/BG · Recent · Palettes
 │   ├─ <BrushPanel>   Presets · Parameters · PressureCurveEditor
 │   ├─ <LayersPanel>  LayerRow[] (drag reorder) · LayerActions
 │   └─ <Navigator>    minimap · zoom slider · rotation
 └─ <MobileDock>/<Sheet>  (mobile)
```

**Lobby (✅ Phase 2, as built):**

```
app/(app)/layout.tsx                 <Providers> (TanStack Query + toasts)
app/(app)/(dashboard)/layout.tsx     desktop sidebar (≥ lg): Brand · NewCanvasLink · SidebarNav · QuotaMeter · SidebarUser
                                     < lg: sticky header with MobileNav (Radix dialog drawer) · Brand · HeaderUser
  canvas/page.tsx                    Suspense → requireUser → <CanvasesView firstName>
    components/canvases/canvases-view.tsx  views home|shared|trash · search (debounced, "/" shortcut) · sort + grid/list
                                     (saved in localStorage) · Recent strip · infinite "Load more" · skeleton/empty/error · mobile FAB
    project-items.tsx                ProjectCard · ProjectRow · ProjectPreview (true aspect ratio, checkerboard) · ProjectMenu
    new-canvas-dialog.tsx            name · Square/Portrait/Landscape/Custom presets · swap · swatches/hex · transparent
    project-dialogs.tsx              RenameDialog · ConfirmDialog
  settings/page.tsx
app/(app)/canvas/[id]/page.tsx       Suspense → requireUser → getProject (404 → not-found.tsx) → <WorkspaceShell>
  components/workspace/workspace-shell.tsx   top bar · disabled tool rail · artboard; on mount: POST /open and,
                                             for editors, upload a background thumbnail if missing
```

Server logic lives in `lib/projects/` (`service.ts`, `authz.ts`, `schemas.ts`, `constants.ts`). Route handlers are thin `withRoute` wrappers around it. The client hooks in `lib/projects/client.ts` make rename/delete/restore/purge optimistic, roll back on error, and invalidate `["projects"]` when a mutation settles.

State ownership:

| State                                           | Owner                                                             |
| ----------------------------------------------- | ----------------------------------------------------------------- |
| Artwork, layers, document metadata              | Y.Doc (shared)                                                    |
| Active tool, brush params, colors, panel layout | Zustand (persisted to localStorage; presets synced to the server) |
| Camera (zoom/pan/rotate)                        | Engine (not React; React only subscribes to throttled snapshots)  |
| Server data (projects, members)                 | TanStack Query                                                    |

## 2.7 Fetch & error-handling strategy

`lib/api-fetch.ts`, shared by all client calls:

- `apiFetch<T>(path, { schema, method, body, signal, retries })`
- Sends JSON with `credentials: 'same-origin'`. Bodies over 64 KB are gzipped with `CompressionStream`, and the server decompresses them.
- Responses are validated with the zod `schema`. A mismatch throws `ApiError{code:'BAD_RESPONSE'}`.
- Error responses always have the shape `{ error: { code, message, details? } }`, which maps to `ApiError` (status, code).
- Retries use exponential backoff with jitter (250 ms × 2ⁿ, max 3). They apply **only** to network errors, 502/503/504 and 429 (which honours `Retry-After`), and **never** to 4xx. Mutations retry only when they carry an `Idempotency-Key` header.
- A 401 triggers a session refetch and then a redirect to `/login?next=`.

Server side: route handlers are wrapped in `withRoute(handler, {auth, role, schema})`. The wrapper catches `ZodError` → 400, `AuthzError` → 403/404, `LimitError` → 409/413, and anything else → a logged 500 with a request id. Stack traces are never leaked.

UI side:

- `error.tsx` per route segment, plus a React error boundary around the editor that offers "Reload editor". Local IndexedDB keeps unsent work.
- Toasts for recoverable errors.
- TanStack Query uses optimistic updates with rollback for rename and delete.

## 2.8 Observability

- Structured JSON logs (pino) in both apps, with a request id and project id.
- Realtime metrics: rooms, connections, messages/s, persist latency, doc size.
- Client: a `PerformanceObserver` for long tasks plus an engine frame-time histogram, sampled to `/api/telemetry` (opt-out).
- Error reporting: Sentry or similar is optional in Phase 10. Artwork data is never sent.

## 2.9 Performance considerations (cross-cutting)

- The editor bundle is code-split away from the lobby. Engine shaders are inlined as strings.
- The lobby is server-rendered, and thumbnails load lazily with `loading="lazy"` plus an ETag.
- Pointer handling never touches React state. UI updates (cursor, zoom %) are throttled to rAF.
- Heavy work runs in a Web Worker: point encoding/decoding, flood fill, export compositing (OffscreenCanvas), and thumbnail generation.
