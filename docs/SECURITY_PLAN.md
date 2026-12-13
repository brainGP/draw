# 7. Security Plan

Related: [Architecture](SYSTEM_ARCHITECTURE.md) · [Database](DATABASE_DESIGN.md) · [Realtime](REALTIME_COLLABORATION_DESIGN.md)

## 7.1 Assets & threat model

| Asset                        | Threats                                                                             |
| ---------------------------- | ----------------------------------------------------------------------------------- |
| User accounts / sessions     | Session theft (XSS, cookie leakage), CSRF, OAuth misconfiguration                   |
| Artwork (docs, GridFS files) | IDOR (guessing project or file ids), leaked share links, viewers writing, data loss |
| Service availability         | Oversized updates, flooding WS or API, storage exhaustion                           |
| Secrets                      | Committing `.env`, leaking via client bundles or logs                               |

Attacker profiles: an anonymous internet user, an authenticated user without access, a viewer trying to escalate, and a malicious editor who sends crafted Yjs updates.

## 7.2 Authorization matrix

| Action                                                                 | Owner | Editor | Viewer         | Non-member |
| ---------------------------------------------------------------------- | ----- | ------ | -------------- | ---------- |
| Open canvas / receive updates                                          | ✅    | ✅     | ✅ (read-only) | ❌ 404     |
| Draw / edit layers / upload patch                                      | ✅    | ✅     | ❌             | ❌         |
| Rename project                                                         | ✅    | ✅     | ❌             | ❌         |
| Resize canvas, change background (F17; before drawing starts only, F8) | ✅    | ❌     | ❌             | ❌         |
| Mark "drawing started" (F8; metadata only)                             | ✅    | ✅     | ❌             | ❌         |
| Create/revoke invite links, change roles, remove members               | ✅    | ❌     | ❌             | ❌         |
| Delete project / restore version                                       | ✅    | ❌     | ❌             | ❌         |
| Duplicate into own projects                                            | ✅    | ✅     | ✅             | ❌         |
| Export                                                                 | ✅    | ✅     | ✅             | ❌         |
| Leave project                                                          | –     | ✅     | ✅             | –          |

- **One authorization function**, `can(user, project, action)` in `packages/shared/authz.ts`, is used by the API **and** the realtime server.
- Non-members get **404, not 403**, so project existence isn't revealed.
- **Project updates check every field** (F17). `PATCH /api/projects/[id]` needs the action for each field present: `rename` for name, `edit` for description, `changeBackground` for background colour or transparency, `resize` for size. A request mixing an allowed field with a forbidden one is refused whole (403), so a rename can't carry a background change. After drawing has started (F8), size and background are refused for everyone (409 `CANVAS_LOCKED`). That check is part of the atomic write, so it holds against a simultaneous first save.
- The realtime server sets `connection.readOnly = true` for viewers, and Hocuspocus drops document updates from read-only connections. Awareness from viewers is allowed (cursors) but size-capped.

## 7.3 Authentication & sessions

- Auth.js v5 with the Google provider (OIDC). It uses `state` + PKCE + nonce, and verifies the id_token audience and issuer. Only verified Google emails are accepted.
- **Database sessions:**
  - Cookie `__Secure-authjs.session-token`: httpOnly, Secure, SameSite=Lax, Path=/, 30-day rolling expiry, updated every 24 h.
  - Sessions are database rows, so they can be revoked server-side (deleting the rows ends them on every device). The "Sign out everywhere" button was removed from Profile on 2026-12-13 at the product owner's request; "Sign out" ends the current session.
- `AUTH_SECRET` is ≥ 32 random bytes. `AUTH_TRUST_HOST` is configured for the deployment platform.
- **Route protection** is layered:
  - `proxy.ts` gives a fast redirect when there's no session cookie, but it is **not trusted**.
  - Every server component and route handler calls `auth()` and checks authz itself.
- **WS tickets:**
  - The token is a JWT (HS256, `REALTIME_TICKET_SECRET`, separate from `AUTH_SECRET`) with `exp` 60 s, `aud: 'realtime'` and `jti`.
  - Tickets are single-use: the realtime server keeps a `jti` cache for 2 minutes.
  - The realtime server **re-checks membership in Mongo** on connect and does not trust the role claim alone.
- **Sign-out** deletes the session, clears the cookie, closes the realtime connection and clears IndexedDB caches (optional; on by default on shared devices).

## 7.4 Sharing links

- Each token is 256-bit random (base64url). Only `sha256(token)` is stored.
- Each link carries a role (editor or viewer; never owner), an expiry (default 7 days), an optional max-use count, and can be revoked.
- Accepting requires sign-in, then creates a membership in a transaction (checks expiry, use count and revocation). The link itself never grants access without an account.
- Invite redemption is rate-limited (per IP and per user), to stop token brute force, which is already infeasible at 256 bits.
- The owner can list active links and members and revoke either. Revocation triggers [realtime revalidation](REALTIME_COLLABORATION_DESIGN.md#permission-change-or-revocation).

## 7.5 Server-side validation

- Every API input is parsed with zod (body, params, query). Strings are length-capped, ObjectIds are validated, and unknown keys are stripped.
- Realtime update validation (see [Realtime §5.5](REALTIME_COLLABORATION_DESIGN.md#55-ordering--conflict-handling)):
  - Role checks, size caps, and zod validation of OpRecords.
  - `by === authenticated userId`.
  - Layer count ≤ 64.
  - Brush params are clamped to sane ranges (for example size ≤ 1000) so no one can force a denial of service on clients' GPUs.
- **Uploads** (thumbnail, patch):
  - MIME is sniffed from magic bytes (WebP/PNG only), with size limits.
  - Decoded dimensions are checked against bbox and canvas size, re-encoded through `sharp` on the server, and stored with server-generated ids.
  - The client's file name is never trusted.
- Mongo injection: no user input goes into query operators. Search strings are regex-escaped, and Mongoose's `sanitizeFilter: true` and `strictQuery` are on.
- The 100-project cap, storage caps and membership changes run in transactions.

## 7.6 Web security headers

- **CSP:**
  - `default-src 'self'; script-src 'self' 'nonce-…' 'strict-dynamic'; style-src 'self' 'unsafe-inline'` (the inline styles come from Tailwind/Radix).
  - `img-src 'self' blob: data: https://lh3.googleusercontent.com; connect-src 'self' wss://rt.<domain>; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'self'; form-action 'self' https://accounts.google.com`.
- `Strict-Transport-Security` (2 years, preload later), `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, and a `Permissions-Policy` that disables camera, microphone and geolocation.
- **CSRF:**
  - SameSite=Lax cookies, plus Auth.js CSRF tokens for its own POSTs.
  - All state-changing API routes check `Origin` against an allowlist and require `Content-Type: application/json`.
  - The WS server checks `Origin` on upgrade.
- **XSS:** React escaping. No `dangerouslySetInnerHTML` with user data. Project names, layer names and text-tool content are rendered as text only. Text-tool content goes into SVG export through proper XML escaping.

## 7.7 Rate limiting & abuse

| Endpoint                        | Limit                                                     |
| ------------------------------- | --------------------------------------------------------- |
| `/api/projects` POST, duplicate | 20/min/user                                               |
| `/ticket`                       | 30/min/user                                               |
| Invite accept                   | 10/min/IP                                                 |
| Patch upload                    | 60/min/user, 2 GB/user total                              |
| WS messages                     | 300 msg/s per connection with burst; awareness ≤ 8 KB/msg |

The MVP implementation is a fixed-window limiter stored in Mongo (TTL collection), so no new infrastructure is needed. It can move to Upstash or Redis when scaling. Vercel WAF and Firewall rules are added in Phase 10.

## 7.8 Protecting artwork

- Every GridFS read goes through `/api/files/[id]`, which checks membership of `metadata.projectId`. Responses are `Cache-Control: private` and are never public or CDN-cached.
- File ids are ObjectIds, so they are guessable. That's why the authz check is mandatory; id secrecy is not relied on.
- Exports are generated client-side from data the user is already allowed to see.
- Atlas uses encryption at rest (default) and TLS for all connections. Network access is restricted to Vercel egress and the realtime host, via a private endpoint or IP access list.
- Logs never contain artwork data, tokens or cookies. Email addresses are redacted to `u***@domain`.

- **Solo canvases saved online (2026-12-13):** `/sync` and `/updates` check access like every project route (viewers read; owners and editors save; anyone else gets 404). Uploads are capped as sent (4 MB) and after unzipping (32 MB, checked while unzipping, so a gzip bomb stops early with 413); a stored canvas is capped at 64 MB unpacked and 15 MB packed. Bytes that aren't a Yjs update get 400. Unlike rooms, stroke authorship isn't verified on solo canvases: only people the owner chose can change them, undo legitimately re-inserts other people's strokes, and solo canvases keep no history of removed ones. Authors there are display data only.
- Sign-out now says drawings are saved to the account; removing this browser's copies loses only changes that haven't gone online yet, and the dialog says when there are some.

## 7.9 Secrets management

- Secrets live only in environment variables: `.env.local` locally (git-ignored), Vercel env vars, and the realtime host's secret store.
- Variables: `AUTH_SECRET`, `AUTH_GOOGLE_ID`, `AUTH_GOOGLE_SECRET`, `MONGODB_URI`, `REALTIME_TICKET_SECRET`, `REALTIME_INTERNAL_HMAC`.
- A committed `.env.example` lists the names only.
- Only `NEXT_PUBLIC_REALTIME_URL` is exposed to the client.
- Secrets get rotated by documented procedures. Tickets are short-lived, so rotating the ticket secret costs only a reconnect.
- Phase 1 adds `gitleaks` to pre-commit/CI.

## 7.10 Storage limits & backups

See [DB §3.7–3.8](DATABASE_DESIGN.md#37-limits). In summary:

- 100 projects, 50 MB doc and about 2 GB soft storage per user.
- Atlas point-in-time recovery plus a weekly off-site dump.
- Soft delete with 30-day recovery, and snapshots for per-project version recovery.

## 7.11 Security testing

- Unit tests for `can()` across the full matrix.
- API integration tests for every route, as a non-member, a viewer and an editor (expecting 404/403).
- Realtime tests: a viewer write is dropped, a forged `by` is rejected, an expired or reused ticket is rejected, an oversized update is closed.
- `npm audit`/`pnpm audit` and Dependabot. OWASP ZAP baseline scan against a staging deployment in Phase 9.
- A manual review checklist before launch: headers, cookies, CSP report-only first, then enforce.

## 7.12 Drawing together (rooms), as built 2026-12-12

- **Who can join:**
  - Only signed-in users (`/room/*` is protected by the proxy; every room API requires a session).
  - A room is found only by its code: 8 characters from a 31-symbol alphabet (about 8.5 × 10^11 codes), generated with `crypto.getRandomValues` and stored with a unique index.
  - Joining is rate-limited (20/min/user), and codes stop working when the room ends or after 7 days (TTL).
  - Outsiders get 404 for room ids and see only a preview (name, host's first name, mode, head count) when they open a code link.
- **Who can change a canvas** (checked on every `POST /api/projects/[id]/updates` and live slice):
  - The caller needs `edit` on the project (`roleFor`/`can`).
  - Side by side: the others are viewers.
  - Relay: while running, only this round's artist may write, plus the previous artist for 5 s after a swap. Nobody may write while paused. At the end, every collaborator is demoted to viewer.
- **Author check:**
  - Every update is decoded with `Y.decodeUpdate`. Each op it inserts must have `by` equal to the caller, or be an op this canvas already had (an undo restoring a removed stroke, recorded in `canvasupdates.opIds`).
  - Layers may only be created in the caller's name.
  - Deletions carry no author and are allowed for anyone who may write.
- **Limits:**
  - Updates are at most 1 MB, sync requests at most 64 KB.
  - Rate limits: updates 900/min, sync 120/min, live slices 220 per 10 s, room actions 60/min, room creation 10/min.
  - One person can host at most 5 open rooms, and a room holds at most 16 people.
- **Joining after the start (2026-12-13):** once a Together or Side-by-side room has started, a new person can only ask to join (`POST /api/rooms/join` answers 202 and stores a pending request, at most 20). Only the host can admit or decline. A waiting person has no access: the room's GET answers 404, and pushes to any canvas are refused until they are admitted. Pending requests (name and avatar only) are visible to the room's participants. Relay rooms still refuse late joiners.
- **Host-only actions:** settings, start, next round, pause/resume, end, and removing someone. Room changes use a revision compare-and-set, so concurrent clicks can't double-advance a round.
- **Indexes:** room collections are never created or indexed automatically (`autoIndex: false, autoCreate: false`); production indexes go through `npm run db:indexes` after review.

## 7.13 Invite links for signed-out visitors (2026-12-12)
- `/room/CODE` is no longer redirected to `/login` by the proxy. Instead, the page reads the session itself:
  - **Signed out:** it shows a static invite card and a "Continue with Google" button that returns to the room. It never looks the code up, so it shows the same thing for real and made-up codes, and nothing about the room (name, host, people).
  - **Signed in:** it behaves as before (join preview, then the room).
- The link preview image (`/og/invite`) and title are the same for every room.
