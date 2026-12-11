# DrawTogether

Collaborative online digital art studio: pressure-sensitive painting, layers, and real-time multi-user canvases.

> **Status: planning phase.** No application code exists yet. Everything in `docs/` describes the *planned* design. See the "Implemented vs planned" table in [PROJECT_OVERVIEW](docs/PROJECT_OVERVIEW.md).

## Planning documents

| # | Document | Contents |
|---|---|---|
| 1 | [PROJECT_OVERVIEW](docs/PROJECT_OVERVIEW.md) | Vision, scope, requirement traceability, status |
| 2 | [SYSTEM_ARCHITECTURE](docs/SYSTEM_ARCHITECTURE.md) | Diagrams, monorepo layout, routes, components, error/fetch strategy |
| 3 | [DATABASE_DESIGN](docs/DATABASE_DESIGN.md) | Mongoose schemas, indexes, GridFS, compression, backups |
| 4 | [DRAWING_ENGINE_DESIGN](docs/DRAWING_ENGINE_DESIGN.md) | Input pipeline, brushes, pressure, WebGL2 renderer, tools |
| 5 | [REALTIME_COLLABORATION_DESIGN](docs/REALTIME_COLLABORATION_DESIGN.md) | Yjs/Hocuspocus, event flows, conflicts, undo, reconnect |
| 6 | [UI_UX_DESIGN](docs/UI_UX_DESIGN.md) | Design language, desktop/tablet/mobile layouts, a11y |
| 7 | [SECURITY_PLAN](docs/SECURITY_PLAN.md) | Threat model, authz matrix, sessions, sharing links |
| 8 | [IMPLEMENTATION_ROADMAP](docs/IMPLEMENTATION_ROADMAP.md) | 10 phases, exit criteria, testing, risks |
| 9 | [TECHNICAL_DECISIONS](docs/TECHNICAL_DECISIONS.md) | ADRs comparing alternatives |

## Planned stack (summary)

- **Web:** Next.js 16 (App Router), TypeScript, Tailwind + Radix, TanStack Query, Zustand
- **Auth:** Auth.js v5 with Google, database sessions in an httpOnly cookie
- **Data:** MongoDB Atlas + Mongoose; binaries in GridFS
- **Drawing:** a custom WebGL2 tile renderer with Pointer Events (pressure and tilt)
- **Realtime:** Yjs CRDT + Hocuspocus WebSocket server (a separate Node service)
- **Monorepo:** pnpm workspaces: `apps/web`, `apps/realtime`, `packages/engine`, `packages/shared`

## Prerequisites (for later phases)

- Node.js 22.15+ (26.x preferred), pnpm 9+
- A MongoDB Atlas cluster (replica set; transactions are required)
- A Google Cloud OAuth client (Web application)
- Secrets go in `.env.local` files only. They are never committed (see `.gitignore`).
