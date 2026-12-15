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

### Realtime over Redis (2026-12-15)

- `REDIS_URL` is server-only (validated in `lib/env.ts`, never `NEXT_PUBLIC_`); `rediss://` (TLS) is required for any host but this machine. Logs carry the error name and code only, never the URL, token or error text.
- Browsers never see channel names or keys. Channels are built only from a validated room id and subscribed only by the stream route after the participant check; messages carry no room id (the receiver takes it from the channel), so a message can't cross rooms. The sender's user id comes from the session, never the browser.
- Every live slice passes the same checks as before (session, same origin, zod, participant, may-draw-now, rate limit) before it is published. Hidden game canvases are still filtered per connection.
- Repeated messages are dropped by (sending instance, sequence); malformed ones are dropped and counted.
- Redis away: live slices are refused (503), never queued or sent through MongoDB instead.
- Still to do (stages 2–4 in REDIS_ARCHITECTURE.md): WebSocket origin checks and message limits, the session/membership cache with invalidation on revocation, and shared rate limits.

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
- Variables: `AUTH_SECRET`, `AUTH_GOOGLE_ID`, `AUTH_GOOGLE_SECRET`, optional `AUTH_FACEBOOK_ID`/`AUTH_FACEBOOK_SECRET` and `AUTH_APPLE_ID`/`AUTH_APPLE_SECRET`, `MONGODB_URI`, `REALTIME_TICKET_SECRET`, `REALTIME_INTERNAL_HMAC`.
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
- **Room passcode (2026-12-14):** the host can give a room a 4-digit passcode (`PATCH /api/rooms/:id {action: "passcode"}`, host only; null turns it off). With it on, the room code alone doesn't let anyone in. `POST /api/rooms/join` without a passcode answers `{passcode: true}` and changes nothing; with `ask: true` it stores a *quiet* request, which the host sees listed without a pop-up and can admit or decline. With the right passcode, the person joins directly (before or after the start), exactly as if admitted.
  - Passcodes are compared in constant time.
  - Each person gets 5 wrong tries per room (`passcodeTries`). After that, even the right passcode is refused and they can only ask. Turning the passcode off clears the tries. The join route's rate limit still applies.
  - The passcode is stored in the room document so the host can read it back. Only the host's room DTO carries it; everyone else, inside or outside, sees only `locked`.
  - It is a light gate for friends, not authentication: 4 digits are guessable in principle, which is why tries are capped per account.
- **Host-only actions:** settings, start, next round, pause/resume, end, and removing someone. Room changes use a revision compare-and-set, so concurrent clicks can't double-advance a round.
- **Indexes:** room collections are never created or indexed automatically (`autoIndex: false, autoCreate: false`); production indexes go through `npm run db:indexes` after review.

## 7.13 Invite links for signed-out visitors (2026-12-12)
- `/room/CODE` is no longer redirected to `/login` by the proxy. Instead, the page reads the session itself:
  - **Signed out:** it shows a static invite card and the sign-in buttons (Google, plus Facebook and Apple when configured) that return to the room. It never looks the code up, so it shows the same thing for real and made-up codes, and nothing about the room (name, host, people).
  - **Signed in:** it behaves as before (join preview, then the room).
- The link preview image (`/og/invite`) and title are the same for every room.

## 7.14 Hardening, usernames and more sign-in options, as built 2026-12-13

- **Sessions, and why there are no refresh tokens.** Refresh tokens exist to renew short-lived access tokens (JWTs) that a server can't revoke. This app doesn't hand out such tokens: the cookie holds an opaque random id of a session row in MongoDB, checked on every request, and deleting the row ends the session at once. So the job a refresh token does here is done by the session itself:
  - 30-day rolling expiry, extended at most once a day (as before);
  - **new: a 90-day absolute lifetime.** A session older than 90 days is deleted on its next use, however active it was (`SESSION_MAX_AGE_MS` in `lib/auth/mongoose-adapter.ts`), so a stolen cookie can't be kept alive forever.
  - If a native app or public API is added later, it gets its own short-lived access tokens with rotating refresh tokens (each use issues a new one and revokes the old; reuse of a revoked one revokes the whole family). Not needed for the web app.
- **Sign-in providers.** Google always; Facebook and Apple when their keys are set (`lib/auth/providers.ts`). Every account needs an email the provider has confirmed: Google and Apple via `email_verified`; Facebook only returns confirmed emails and none for phone-only accounts, which are refused.
  - **No automatic account merging by email.** Someone else could control that address on the other service. A second provider with a known email gets "sign in the way you did before, then connect it in Profile". Profile → "Connect another way to sign in" runs the provider's sign-in while signed in, which links it to the current account.
  - **Apple** answers with a cross-site POST. Its short-lived handshake cookies (`state`, `nonce`, return address) are SameSite=None + Secure on HTTPS; the session cookie stays Lax.
  - The browser only follows a sign-in address on this site or the chosen provider's consent page (`PROVIDER_ORIGINS`).
- **Usernames.** 3–20 characters (`a–z 0–9 _ .`, starting with a letter), stored lowercase, reserved names refused, checked by the same rules in the browser and on the server, and unique by a partial unique index (`users.username`, only where set). Two people racing for one name: the index lets one win, the other gets 409. The name others see in rooms is the username; changing it renames the person in rooms that are still going. Rate limits: checks 60/min, changes 10/hour per user.
- **Headers (what `helmet` does, in `lib/security/headers.ts`):** CSP, HSTS (2 years), `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Permissions-Policy` (camera, microphone, geolocation, payment, USB, topics off), `Cross-Origin-Opener-Policy: same-origin`, `Cross-Origin-Resource-Policy: same-site`, `Origin-Agent-Cluster`, `X-DNS-Prefetch-Control: off`, `X-Permitted-Cross-Domain-Policies: none`.
  - **CSP:** `default-src 'self'`; scripts only from this site; images from this site plus Google/Facebook avatar CDNs; `connect-src 'self'` (no sending data elsewhere); `object-src`, `frame-src`, `frame-ancestors 'none'`; `base-uri 'self'`; forms only to this site and the sign-in providers. Development adds `'unsafe-eval'` and the hot-reload socket.
  - **Trade-off:** inline scripts are still allowed, because Next.js streams page data in inline scripts. A per-request nonce would remove `'unsafe-inline'`, but makes every page fully dynamic (no static shells). Revisit if the app ever renders untrusted HTML; React escaping is the XSS defence today.
- **Rate limiting:** starting a sign-in is limited to 20/min per IP (`TooManyAttempts` on the login page). The per-route limiters stay per instance (§7.7). The global layer belongs to the host: on Vercel, add a WAF rate-limit rule on `/api/*` (for example 600 requests/min per IP) and enable Bot Protection. That needs no code.

## 7.15 Still to do (security roadmap)

| Item | Why | When |
| --- | --- | --- |
| Shared rate-limit store (Redis/Upstash, or Mongo TTL) | The in-memory limits count per server instance | Before heavy traffic, or with payments |
| WAF rules + bot protection | Global per-IP limits, scraping, credential stuffing at the edge | At launch (dashboard only) |
| Account deletion + data export | Users' right to leave; required by app stores and privacy laws | Before public launch |
| Audit log (sign-in, provider connected, username changed, room ended) | Investigating abuse and support requests | With payments |
| Reporting / blocking users in rooms, username moderation | Usernames are public to friends; offensive names will happen | Before rooms are public |
| Dependency scanning in CI (`npm audit`, Dependabot), secret scanning | Supply chain | Now (repo settings) |
| CSP `report-to` endpoint | See violations in production | After launch |
| Nonce CSP (no `'unsafe-inline'`) | Stronger XSS containment | If untrusted HTML is ever rendered |

### Payments (future plan)

Designed so adding a paid plan doesn't weaken anything above:

- **The provider holds the card.** Use hosted checkout and a customer portal; card numbers never reach this app's servers or pages (this keeps PCI scope minimal). The provider is chosen when payments are built.
- **Entitlements come only from webhooks.** A `subscriptions` record (userId, provider customer id, plan, status, current period end) is written only by the webhook handler after verifying its signature, and processing is idempotent (the event id stored with a unique index). The success redirect after checkout never grants anything by itself.
- **Checks on the server.** Plan limits (canvas count, room size, storage) are enforced in the same services that enforce today's limits; the client only displays them.
- **Headers then change:** `Permissions-Policy` `payment=(self)` and the provider's checkout origin in `form-action`/`frame-src` if it's embedded.
- **Secrets:** the provider's API key and webhook secret are server-only environment variables, like the others (§7.9).

## 7.16 Account deletion and legal pages, as built 2026-12-13

- **Profile → Delete account** (`DELETE /api/me`, `lib/users/delete-account.ts`). The dialog asks the person to type their username (or `delete` before they have one); the server checks the same word, so a stray or forged request can't delete an account (and the route also has the usual same-origin check). Limited to 5 tries an hour.
  - Deleted: their canvases (with Recently deleted and room canvases), saved drawings, history, thumbnails and opens; their place in every room (rooms they host end); access grants on others' canvases; provider links, sessions and the user record. Author ids on others' canvases (`canvasupdates.by`, `projects.lastEditedBy`) are cleared; the strokes stay part of those drawings.
  - Every step can be repeated, and the user record goes last, so a failure halfway is finished by trying again.
  - The response clears the session cookie; the browser then clears its local canvas copies.
- **Public pages:** `/privacy`, `/terms`, `/data-deletion` (indexed, in the sitemap, linked from the landing page, login, invite cards and Profile). `/data-deletion` is the "data deletion instructions URL" for Facebook and Apple.
- `CONTACT_EMAIL` (optional, public) adds a contact address to those pages.

## 7.17 Party games: secrets per person (2026-12-13)

- **One view per person.** Rooms used to send the same `RoomDTO` to everyone. Games hold secrets (the impostor word and who it is, everyone's telephone entries, votes), so `toRoomDTO(room, now, viewer)` adds `game` only through `gameView`, per viewer, on every path: GET, actions, join, "your rooms" and each stream connection (the stream knows its user). With no viewer, `game` is null.
- **What each person gets.** The impostor never receives the word until the results, and nobody receives `impostorId` before the guess phase. Telephone players receive only the entry before their step (a sentence to draw, or a drawing to describe), and books only during the reveal, up to where the host has shown. Votes stay private (only your own) until the results.
- **Hidden canvases.** Battle drawings and telephone drawings are created without collaborators, so the existing project access check refuses everyone else (404). Viewers are added only when a phase opens them. The room stream also drops `update` and `live` events for canvases the person may not see (`canSeeCanvas`), because the hub fans out by room.
- **Turns are enforced on the server.** `mayDrawInGame` decides who may write a canvas update or send a live slice in each phase (403 `NOT_YOUR_TURN`). "One stroke per turn" in Impostor is enforced by the client; the server enforces whose turn it is.
- **Secrets are picked on the server** with `crypto.getRandomValues` (word, impostor, order).
- Tests: `test/games.test.ts` (rules and views), `test/games-api.test.ts` (real routes: hidden canvases, turns, private votes, no word for the impostor).
