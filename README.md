# CanvasTogether

Canonical domain: **https://canvastogether.com**. Deployment/domain verification is managed separately.

Separate read-only admin application: [`apps/admin`](apps/admin/README.md), architecture and
security boundaries in [Admin architecture](docs/ADMIN_ARCHITECTURE.md). Run locally with
`npm run dev:admin` (port 3001); it has its own deployment, authentication and configuration.

Security: [reporting](SECURITY.md), [GitHub/admin/payment hardening and remaining release gates](docs/SECURITY_HARDENING.md).

Collaborative online digital art studio: pressure-sensitive painting, layers, and real-time multi-user canvases.

> **Historical overview below:** the Phase 1–2 status and layout on this page predate the current drawing engine, HTTP/SSE sync and separate realtime service. For the C1/C2/C2-A stabilization scope, measured local validation and remaining release gaps, see [C2-A stabilization](docs/perf/C2A_STABILIZATION.md). Planning documents are not proof of deployed behavior.

> **Status: Phases 1–2 are implemented.** Phase 1 covers Google sign-in, database sessions, protected routes and the profile page. Phase 2 covers the project lobby and project management, and the New canvas dialog opens a placeholder workspace. The drawing engine and collaboration are **planned** and not built yet. Real Google OAuth and MongoDB Atlas are **unverified** until you add `apps/web/.env.local`. See the status table in [PROJECT_OVERVIEW](docs/PROJECT_OVERVIEW.md#15-implemented-vs-planned).

## Setup

### 1. Prerequisites

- Node.js **22.15+** (26.x recommended) and npm 10+
- A **MongoDB Atlas** cluster (any tier; a replica set is required for transactions in later phases)
- A **Google Cloud OAuth client** of type "Web application"

### 2. Install

```bash
npm install
```

### 3. Configure environment

```bash
cp apps/web/.env.example apps/web/.env.local
```

Fill in `apps/web/.env.local`:

| Variable             | Where to get it                                                                                      |
| -------------------- | ---------------------------------------------------------------------------------------------------- |
| `AUTH_SECRET`        | `openssl rand -base64 32`                                                                            |
| `AUTH_GOOGLE_ID`     | Google Cloud Console → APIs & Services → Credentials → OAuth client ID (Web application) → Client ID |
| `AUTH_GOOGLE_SECRET` | Same OAuth client → Client secret                                                                    |
| `MONGODB_URI`        | Atlas → Connect → Drivers → connection string (`mongodb+srv://…`)                                    |
| `MONGODB_DB`         | Optional, default `drawtogether`. The app only touches this database.                                |

Google OAuth client settings:

- **Authorized JavaScript origins:** `http://localhost:3000`
- **Authorized redirect URIs:** `http://localhost:3000/api/auth/callback/google`
- OAuth consent screen: scopes `openid`, `email`, `profile`. While the app is in "Testing" mode, add your Google account as a test user.

Atlas: add your current IP under **Network Access**, and create a database user with `readWrite` on the `drawtogether` database.

### 4. Verify the database connection (read-only)

```bash
npm run db:check -w web
```

### 5. Run

```bash
npm run dev        # http://localhost:3000
```

## Scripts (from the repo root)

| Command                                                 | What it does                                                                                                          |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `npm run dev`                                           | Next.js dev server                                                                                                    |
| `npm run build` / `npm start`                           | Production build and server                                                                                           |
| `npm run typecheck`                                     | Route type generation + `tsc --noEmit`                                                                                |
| `npm run lint`                                          | ESLint (next/core-web-vitals + TypeScript rules)                                                                      |
| `npm run format` / `format:check`                       | Prettier (with Tailwind class sorting)                                                                                |
| `npm test`                                              | Vitest unit and integration tests (uses a throwaway in-memory MongoDB, never Atlas)                                   |
| `npm run check`                                         | typecheck + lint + format check + tests                                                                               |
| `npm run test:e2e`                                      | Production build + Playwright browser tests (lobby workflows, responsive layouts) on an in-memory MongoDB replica set |
| `npm run build && node apps/web/scripts/smoke-auth.mjs` | End-to-end auth smoke test of the production build against an in-memory MongoDB, with placeholder Google credentials  |
| `npm run db:check -w web`                               | Read-only ping of your real MongoDB                                                                                   |

## Project layout

```
apps/web/                 Next.js 16 App Router (Cache Components enabled)
  auth.ts                 Auth.js v5: Google provider, database sessions
  proxy.ts                Optimistic route guard (cookie presence only)
  app/                    Pages: / · /login · /lobby · /settings · /canvas/[id] · /api/{auth,health,me,projects}
  components/             UI (Radix primitives + Tailwind tokens)
  lib/auth/               Mongoose adapter for Auth.js, session data-access layer, redirect safety
  lib/db/connect.ts       Cached Mongoose connection (reused across requests)
  lib/api/                withRoute() server wrapper, apiFetch() client, ApiError
  lib/storage/            BinaryStorage interface + GridFS implementation (thumbnails)
  lib/projects/           Project service (limit, pagination, authz), zod schemas, client hooks
  components/{dashboard,lobby,workspace}/  Lobby and workspace UI
  models/                 User, Account, Session, Project
  test/                   Vitest suites (unit, service, API)
  e2e/                    Playwright browser tests
docs/                     Planning documents (architecture, security, roadmap, …)
```

## Planning documents

| #   | Document                                                               | Contents                                                             |
| --- | ---------------------------------------------------------------------- | -------------------------------------------------------------------- |
| 1   | [PROJECT_OVERVIEW](docs/PROJECT_OVERVIEW.md)                           | Vision, scope, requirement traceability, status                      |
| 2   | [SYSTEM_ARCHITECTURE](docs/SYSTEM_ARCHITECTURE.md)                     | Diagrams, monorepo layout, routes, components, error/fetch strategy  |
| 3   | [DATABASE_DESIGN](docs/DATABASE_DESIGN.md)                             | Mongoose schemas, indexes, GridFS, compression, backups              |
| 4   | [DRAWING_ENGINE_DESIGN](docs/DRAWING_ENGINE_DESIGN.md)                 | Input pipeline, brushes, pressure, WebGL2 renderer, tools            |
| 5   | [REALTIME_COLLABORATION_DESIGN](docs/REALTIME_COLLABORATION_DESIGN.md) | Yjs/Hocuspocus, event flows, conflicts, undo, reconnect              |
| 6   | [UI_UX_DESIGN](docs/UI_UX_DESIGN.md)                                   | Design language, desktop/tablet/mobile layouts, a11y                 |
| 7   | [SECURITY_PLAN](docs/SECURITY_PLAN.md)                                 | Threat model, authz matrix, sessions, sharing links                  |
| 8   | [IMPLEMENTATION_ROADMAP](docs/IMPLEMENTATION_ROADMAP.md)               | 10 phases, exit criteria, testing, risks                             |
| 9   | [TECHNICAL_DECISIONS](docs/TECHNICAL_DECISIONS.md)                     | ADRs comparing alternatives                                          |
| 10  | [DRAWING_DOCUMENT_FORMAT](docs/DRAWING_DOCUMENT_FORMAT.md)             | Yjs document schema, op records, binary stroke codec, versioning     |
| 11  | [RENDERING_PERFORMANCE](docs/RENDERING_PERFORMANCE.md)                 | Performance targets, memory budgets, measurement, recovery           |
| 12  | [DRAWING_WORKSPACE_UX](docs/DRAWING_WORKSPACE_UX.md)                   | Desktop, tablet and phone workspace layouts                          |
| 13  | [PHASE_3_IMPLEMENTATION_PLAN](docs/PHASE_3_IMPLEMENTATION_PLAN.md)     | Phase 2 review findings, Phase 3 scope, milestones, tests (approved) |
| 14  | [DEPLOYMENT](docs/DEPLOYMENT.md)                                       | Deploying to Vercel: Atlas, Google OAuth, env vars, checks           |

### Phase 1 deviations from the plan

- **npm workspaces instead of pnpm.** pnpm isn't installed on this machine, and npm workspaces need no extra global tool. Switching later is mechanical.
- **Our own Mongoose adapter for Auth.js instead of `@auth/mongodb-adapter`.** That package peers on MongoDB driver v6, while Mongoose 9 uses driver v7. Our adapter is small and tested, and it keeps one set of schemas.
- **Auth.js is `next-auth@5.0.0-beta.32`, pinned exactly.** v5 has no stable release yet.
- **CI is still deferred** because there is no remote repository yet. Playwright was added in Phase 2.
- **A nonce-based CSP is deferred to Phase 9** as planned. Baseline security headers are set in `next.config.ts`.

### Phase 2 deviations from the plan

- **Collaborators are embedded in the project** instead of living in a separate `memberships` collection. The list is bounded at 50, one read authorizes a project, and role changes are atomic. See DATABASE_DESIGN §3.2.
- **The canvas workspace is a placeholder.** It shows the artboard at the right aspect ratio and background, but has no drawing tools; those come in Phase 3.
- **New dependencies:** `@tanstack/react-query`, which the plan already called for, and `@playwright/test` (dev only).

# draw
