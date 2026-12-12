# 1. Project Overview — DrawTogether

Related: [Architecture](SYSTEM_ARCHITECTURE.md) · [Roadmap](IMPLEMENTATION_ROADMAP.md) · [Decisions](TECHNICAL_DECISIONS.md)

## 1.1 Vision
DrawTogether is a browser-based digital painting studio. It aims to feel like dedicated desktop painting software, with pressure-sensitive brushes, layers and a responsive canvas, and lets several people paint on the same canvas live. It is an original product: the interface and brushes are our own and do not imitate any specific existing application.

## 1.2 Target users
| Persona | Needs |
|---|---|
| **Illustrator with a tablet** (Wacom/XP-Pen/Huion, iPad + Pencil) | Real pressure and tilt, low latency, good brushes, layers, high-res export |
| **Casual sketcher** (mouse/touch) | Simple tools, good defaults, works on a phone |
| **Collaborators** (classes, friends, small studios) | Share a link, see each other's cursors, paint at the same time without conflicts |

## 1.3 Scope

### MVP (Phases 1–9)
- Google sign-in/out, profile (name, avatar), protected routes, persistent session
- Lobby: create, rename, duplicate, delete (with confirmation), search, sort, grid/list views, thumbnails, shared indicator, 100-project cap
- Drawing engine: 10 built-in brush presets plus custom presets, full brush parameters, pressure/tilt, stabilization
- Tools: brush, eraser, eyedropper, fill, selection (rect, ellipse, lasso), move, transform, rectangle, ellipse/circle, line, polygon, text, hand
- Color system: wheel, SV square, HEX/RGB/HSL, foreground/background, recent colors, palettes
- Canvas: zoom (wheel, pinch), pan, fit, reset, rotate view, background, dimensions, grid/guides, HiDPI
- Layers: add, delete, rename, reorder, hide, opacity, lock, merge down, duplicate, blend modes
- Realtime: share links with roles, live strokes, cursors, presence, per-user undo, reconnect, offline buffer
- Save: autosave, manual save (Ctrl+S forces a flush and a snapshot), status indicator, version snapshots, recovery
- Export: PNG and JPG at 1×/2×/4×, and SVG with the limits described in §4.10 of the engine doc
- Responsive desktop, tablet and mobile layouts

### Later (post-MVP)
- Brush texture import, a brush marketplace, animation/onion skin, PSD import/export, comments on the canvas, voice chat, a public gallery, team workspaces, horizontal WS scaling with Redis

### Non-goals
- Physically simulated wet media (true pigment diffusion). Watercolor and oil are approximated (see [engine](DRAWING_ENGINE_DESIGN.md#45-brush-presets)).
- Native desktop apps
- Pressure simulated from mouse velocity (explicitly excluded by the requirements)

## 1.4 Success metrics (targets)
| Metric | Target |
|---|---|
| Input-to-ink latency (local, 60 Hz display) | ≤ 16 ms p95 |
| Frame rate while painting a 4096² canvas with 20 layers on a mid-range laptop | ≥ 55 fps |
| Remote stroke visible to a peer (same region) | ≤ 150 ms p95 |
| Project open time (≤ 5k ops, with checkpoint) | ≤ 2 s |
| Data loss on crash or network drop | 0 committed strokes (IndexedDB plus server persistence) |

## 1.5 Implemented vs planned

| Area | Status |
|---|---|
| Planning documents | ✅ Written |
| Project foundation (Next.js 16, TS, Tailwind/Radix, ESLint, Prettier, Vitest) | ✅ Phase 1 |
| MongoDB connection (Mongoose, cached connection), User/Account/Session models | ✅ Phase 1. Tested on in-memory MongoDB; Atlas still needs your URI. |
| Database sessions, httpOnly cookie, sign-out, expiry, protected routes | ✅ Phase 1. End-to-end smoke test on the production build. |
| Google sign-in | ⚠️ Implemented; the app builds a correct Google redirect with the real client ID (PKCE S256, checked 2026-12-12). **A real browser sign-in has not been completed yet**, so it isn't claimed to work. |
| Landing, sign-in, profile pages | ✅ Phase 1 |
| "Sign out everywhere" | ✅ Phase 1.1. The end-to-end smoke test covers it, including a second device and a cross-site POST that must be refused. |
| GridFS storage interface | ✅ Used by the project thumbnail API (Phase 2) |
| Lobby dashboard: sidebar/mobile nav, welcome, quota meter, Recent, All, search, sort, grid/list, Shared with me, Recently deleted | ✅ Phase 2. Playwright end-to-end tests at 375/820/1280/1440 px. |
| Project create/open/rename/duplicate/delete/restore/delete forever | ✅ Phase 2. Service, API and browser tests. |
| 100-project limit (backend, concurrency-safe) | ✅ Phase 2. Atomic counter in a transaction; tested with 120 parallel creates. |
| New-canvas dialog (presets, custom size, background color, transparent) | ✅ Phase 2 |
| Thumbnails (GridFS) | ✅ Phase 3 (M7): rendered from the artwork by the engine, uploaded after saves; size-capped and rate-limited (30/min per user, per server instance). |
| Drawing workspace `/canvas/[id]` | ✅ Phase 3 (M5/M6): WebGL2 canvas, 6 brush presets with eraser, lasso fill, eyedropper, colour picker with primary/secondary colours, brush-size cursor, layers (add, delete, reorder, visibility, lock, opacity, blend, rename; all undoable), undo/redo, zoom/pan/fit, shortcuts, two-finger pan and pinch, palm rejection after pen use, phone dock with sheets, read-only view for viewers. Saved on this device only (IndexedDB); not synced or backed up. Drawing together (realtime, join codes) is not built yet. |
| Collaborators/permissions data model + role checks | ⚠️ Model and authorization enforced and tested. No UI or API to invite or manage members yet (Phase 7). |
| Automatic purge of trash after 30 days | ⏳ Planned for Phase 9 (manual "Delete forever" works now) |
| CI pipeline | ⏳ Not set up (no remote repository). All checks run locally. |
| MongoDB Atlas | ⚠️ Connection checked read-only (2026-12-12). The `draw` database has no app indexes and was not changed. A separate `draw_dev` database has the app's 14 indexes (`npm run db:indexes`, which refuses `draw`). Tests still use in-memory MongoDB. |
| Drawing engine, brushes, layers | ✅ Phase 3 (M0–M7), single user. Open: real pen hardware, T2 60 fps sign-off, manual iPad/Android sessions, worker render-host experiment, texture/grain brushes. See [PHASE_3_IMPLEMENTATION_PLAN.md](PHASE_3_IMPLEMENTATION_PLAN.md). |
| Visual redesign (DESIGN.md: playful pages, calm studio) | ✅ 2026-12-12. Outfit substitutes for the unavailable Wallop font ([UI_UX_DESIGN.md](UI_UX_DESIGN.md)). Layout tests at 9 widths (320–1920). |
| Collaboration, export | ⏳ Planned (Phases 4–10) |

This table will be updated at the end of every phase. A feature is marked ✅ only when it works end to end and is covered by tests. UI mockups don't count.

## 1.6 Requirement traceability

| Brief § | Requirement | Where designed |
|---|---|---|
| 1 | Vision | This doc |
| 2 | Google auth, sessions, protected routes | [Architecture §2.5](SYSTEM_ARCHITECTURE.md#25-authentication--session-flow), [Security §7.3](SECURITY_PLAN.md#73-authentication--sessions) |
| 3 | Lobby, 100-project cap | [Architecture §2.4](SYSTEM_ARCHITECTURE.md#24-routes), [DB §3.2](DATABASE_DESIGN.md#32-collections--mongoose-schemas), [UI §6.4](UI_UX_DESIGN.md#64-lobby) |
| 4 | Brushes, customization, tablets | [Engine §4.3–4.5](DRAWING_ENGINE_DESIGN.md) |
| 5 | Tools | [Engine §4.8](DRAWING_ENGINE_DESIGN.md#48-tools) |
| 6 | Color system | [UI §6.6](UI_UX_DESIGN.md#66-color-picker) |
| 7 | Canvas experience | [Engine §4.7](DRAWING_ENGINE_DESIGN.md#47-viewport-camera--hidpi) |
| 8 | Layers | [Engine §4.6](DRAWING_ENGINE_DESIGN.md#46-renderer-webgl2-tiles-layers), [Realtime §5.2](REALTIME_COLLABORATION_DESIGN.md#52-shared-document-schema-yjs) |
| 9 | Realtime collaboration | [Realtime](REALTIME_COLLABORATION_DESIGN.md) |
| 10 | Save/export | [DB §3.4–3.6](DATABASE_DESIGN.md), [Engine §4.10](DRAWING_ENGINE_DESIGN.md#410-export) |
| 11 | Responsive | [UI §6.3](UI_UX_DESIGN.md#63-layouts-by-device) |
| 12 | UI/UX | [UI](UI_UX_DESIGN.md) |
| 13 | Technology evaluation | [Decisions](TECHNICAL_DECISIONS.md) |
| 14 | Security, storage limits, backups | [Security](SECURITY_PLAN.md), [DB §3.7–3.8](DATABASE_DESIGN.md#37-limits) |
| 15 | Deliverables | `docs/` (these 9 files) |
| 16 | Phases | [Roadmap](IMPLEMENTATION_ROADMAP.md) |
| 17 | Rules | Followed: no code yet, no deployment, no secrets |
