# Separate admin application — design and implementation

**Current action update:** [Audited admin actions](ADMIN_ACTIONS.md) supersedes the initial
read-only scope below. The historical architecture/report remains as evidence for that release.

**Read-only monitoring update (2026-12-19):** [Admin monitoring](ADMIN_MONITORING.md)
and `apps/admin/README.md` describe the current eleven-section UI and optional dedicated
Paddle/Fly/Upstash GET integrations. The original no-provider-access descriptions and test
totals below record the initial seven-section implementation. That monitoring release introduced no business mutation; the subsequent action update is documented separately.

## Approved scope

The owner requested the product's design system with separate admin code, then selected
an independent `apps/admin` application/deployment/domain. The first release is explicitly
**read-only**. There are no ban, delete, refund, grant, impersonation, cron-trigger,
checkpoint or recovery actions. Public-site business logic and production configuration
are unchanged.

```mermaid
flowchart LR
    A[Admin browser] --> F[apps/admin frontend]
    F --> D[Server components / GET api/admin]
    D --> G[Admin Auth.js session + ID allowlist]
    G --> S[Read-only metadata service]
    S --> M[(Existing MongoDB collections)]
    G --> I[Google OAuth: existing linked accounts only]
    G --> T[(Existing session collection)]
    U[Shared UI tokens / components] --> F
```

Frontend lives in `components/admin-dashboard.tsx`; backend lives in `lib/admin`,
`lib/auth`, `lib/db` and `app/api`. It is a separate full-stack Next.js process, not a
public-site `/admin` route or a new standalone API service. `@admin` resolves local code;
`@` resolves selected shared public-app source. Sharing components/models avoids visual
and schema drift; independent deployment does not mean an independent source repository.
Further extraction into shared packages is optional future work, not required to run it.

## Research and decisions

- Current app: Auth.js database sessions, Mongoose, owner-gated durable canvas writes,
  Redis/Fly transient realtime, and secret-protected maintenance. Historical architecture
  documents contain superseded realtime plans; the admin does not use those planned paths.
- The installed Next.js Cache Components guidance requires request-time session reads
  behind Suspense. `getCurrentAdminUser` calls `connection()`, reads this app's Auth.js
  instance and returns only an ID. Administrative data is not put in `use cache` or a
  shared client store. Admin links disable prefetching.
- [Next.js authentication guidance](https://nextjs.org/docs/app/guides/authentication)
  recommends authorization in a data-access layer and limited DTOs.
- [OWASP authorization guidance](https://cheatsheetseries.owasp.org/cheatsheets/Authorization_Cheat_Sheet.html)
  recommends deny-by-default access and permission checks at every data entry point.
- A server-owned immutable User ID allowlist is the initial provisioning mechanism. No
  email/domain grants, browser role flags or public role editor. Missing, malformed or
  oversized configuration denies everyone. This does not create a general multi-role RBAC
  system. Separate support, billing and moderation roles require explicit future policies.
- Google login requires an already linked, verified identity whose stored User ID is
  allowlisted. The adapter rejects enrollment and linking. Session and handshake cookies
  have separate `__Host-` names, host-only scope and Secure in production. Admin-issued
  token namespacing and an absolute eight-hour server-side lifetime prevent a shared
  session collection from admitting public-site sessions. Admin logout ends its
  own session. Removing a grant prevents subsequent dashboard and API data reads.

## Capabilities and evidence boundaries

| View | Current capability | Important limitation |
| --- | --- | --- |
| Overview | Approximate account/canvas/room/subscription collection totals | Includes retained records; not active users, revenue or realtime capacity. Independent reads. |
| Users | Username, masked email, effective Free/Pro, stored quota count, deletion hold | No full account/profile dump, session tokens, checkout tokens or role changes. |
| Canvases | Ownership, dimensions, kind, trash/archive status, metadata time | No artwork, thumbnail, Yjs, blobs, recovery bytes or storage-size calculation. |
| Rooms | Host ID, mode, stored status, strict expiry interpretation | No join code, passcode, game answers, participant identities or live socket count. |
| Billing | Local plan/status/source/end and pending provider cancellation | No Paddle call; not a payment verification, reconciliation, refund or grant interface. |
| Maintenance | Last recorded job time, lease and whitelisted numeric result counters | No cron invocation, raw error payload or proof that a scheduler is working. |
| Security | Current account ID, access boundary and verification gaps | Not an infrastructure scanner, MFA implementation or durable audit trail. |

Lists use descending `_id` keyset pagination, 24 records plus one sentinel, and an optional
exact record-ID lookup. No regex search, arbitrary filters, offset scans, export-all or
history reads. Every admin query has a 2,500 ms database execution deadline. These are
initial administrative request bounds, not measured F6 acceptance budgets. Existing `_id`
indexes support listing/lookups; no schema, index or migration is added. Counts are
explicitly estimated, not exact scans. A timeout propagates as unavailable rather than a
misleading empty or healthy result.

The admin has its own connection pool/cache and disables automatic collection and index
creation, including development. The shared web connector is intentionally not reused:
its development auto-index behavior is unsuitable for this control plane. Login/logout
still require normal session lifecycle writes. The dashboard/backend perform no business
data writes. Enforce DB-level least privilege separately; TypeScript/lint are not a DB
security boundary.

Unknown/malformed dates and counters are shown as not recorded or unassessable. Room
expiry uses `expiresAt <= now`; TTL lag cannot make an expired room appear within expiry.
Subscription rows are distinguished from the effective entitlement calculation used in
Users. Errors expose generic messages, never connection strings or raw provider payloads.
No credentials or allowlist values are sent to the client. All routes advertise noindex,
no-referrer and no-store, with existing product security headers.

## Design and accessibility

The existing Card, Button, Input, Label, typography and brand mark are reused. Colors,
radii and focus styles import the public app's tokens. No drawing UI is copied into admin.
Font stacks use existing token fallbacks without adding a font download dependency.
Desktop uses a left navigation slab; mobile uses a horizontally scrollable navigation
strip. Wide tables scroll within their own accessible keyboard-focusable region rather
than overflowing the page. Headers use table scopes, names are React-escaped, and a skip
link leads to content. No dead or simulated mutation controls appear in the live UI.

## Validation and remaining gates

Use `env -u REALTIME_TICKET_SECRET npm run check:admin` for the independent service-free
quality gate, and `npm run test:admin:browser` with the same environment prefix for actual
browser presentation fixtures. The root typecheck, lint and test scripts include admin;
the root build remains the public-site build. `build:admin` builds the independent app.

Unit tests cover strict grants and queries, existing-account login, cookie policy,
revocation, connector no-DDL configuration/retry, read projections, DTO redaction,
pagination, exact expiry, estimated-count wording, job payload whitelisting, API failures,
and HTML escaping. Model/session methods are mocked; this is not MongoDB, OAuth or
deployed cookie evidence. Browser fixtures compile the real presentation and test desktop
1440px/mobile 390px in Chromium, Firefox and WebKit; all requests are intercepted in memory.
They do not start a web server or call the admin API, OAuth or a database.

The initial production build and its escalated retry both stopped at Turbopack's internal
CSS worker port with `Operation not permitted (os error 1)`. No bundler switch or build
bypass was used; production build remains **BLOCKED** in this execution environment.
Normal-terminal build, isolated staging database/OAuth/cookie integration, deployment,
provider MFA/access gateway, protected access logging and operational rollout remain
unverified. F6 production resource budgets remain unmeasured by this work.

Workspace dependencies reuse already locked package versions. Offline lock regeneration
initially required recording the admin workspace's ESLint 10.16 placement (the root has
ESLint 9); the subsequent offline, ignore-scripts lock validation completed successfully.
No new third-party library or existing package version is introduced.

### Local validation record

| Command | Result |
| --- | --- |
| `env -u REALTIME_TICKET_SECRET npm run check:admin` | PASS: Typecheck, ESLint, formatting and 25 service-free tests across 6 files. |
| `env -u REALTIME_TICKET_SECRET npm run typecheck -w web` | PASS; shared sources still typecheck in the public application. |
| `env -u REALTIME_TICKET_SECRET npm run format:check` | PASS for the repository. |
| `env -u REALTIME_TICKET_SECRET node apps/admin/scripts/browser-check.mjs` | PASS, Chromium 160 / Firefox 162 / WebKit 27.2, at 1440px and 390px. Screenshot/results artifacts are outside the repository. |
| `env -u REALTIME_TICKET_SECRET npm run build -w @drawtogether/admin` | BLOCKED by internal-port EPERM, including an escalated retry. |
| `env -u REALTIME_TICKET_SECRET npm install --package-lock-only --ignore-scripts --offline --no-audit --no-fund` | PASS after existing ESLint placement was included; no download or install scripts. |
| `git diff --check` | PASS. |

The root `check` was not run: it includes the public app's database integration setup,
which is outside this service-free admin validation. No database/service connection,
index/migration, production operation, staging, commit, push or deployment was performed.
Initial test iterations caught an invalid fixture ID and an incorrect fluent-query mock;
they were corrected in the fixtures. A connector test initially measured cleared mock
history; it now initializes the module inside the test, retaining its no-DDL assertions.
The browser harness initially needed a corrected virtual entry and Next.js build-time
environment constants. Those fixture issues were not used as evidence of application
correctness before the final passing runs.
