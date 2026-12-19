# CanvasTogether Admin

A separate Next.js frontend/backend, deployed independently of `apps/web`.
The public application's routes, authentication and canvas writes are unchanged.

The dashboard includes Users/Canvases/Rooms, local Billing, per-account Activity,
subscription-scoped Payments/Refunds, Services, Maintenance, Security and Admin actions.
Selected users now have audited profile/session, manual Pro and separately confirmed Paddle
refund/cancel commands; selected rooms can be ended. Financial writes default to disabled.
See [action contracts, storage provisioning, credentials and recovery](../../docs/ADMIN_ACTIONS.md).

## Local use

From the repository root:

```sh
npm run dev:admin
env -u REALTIME_TICKET_SECRET npm run check:admin
env -u REALTIME_TICKET_SECRET npm run test:admin:browser
env -u REALTIME_TICKET_SECRET npm run build:admin
```

Open `http://localhost:3001`. The root dashboard and `/api/admin` both require an admin
session. No configuration means access is denied. The browser test uses fixture data and
does not prove OAuth, actual MongoDB reads or deployment behavior.

## Separate configuration

Configure these **only in the admin application's own environment**; do not copy or print
the public app's environment file. This task does not configure any environment or service.

| Name                                   | Purpose                                                                                                                                 |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `ADMIN_USER_IDS`                       | Comma-separated existing 24-hex User IDs; no emails, wildcards or public registration. Invalid entries deny everyone.                   |
| `AUTH_SECRET`                          | A dedicated admin Auth.js secret, separate from the public site.                                                                        |
| `AUTH_URL`                             | This app's exact origin, e.g. `http://localhost:3001` locally; HTTPS for deployment.                                                    |
| `AUTH_GOOGLE_ID`, `AUTH_GOOGLE_SECRET` | Google OAuth credentials configured for this admin callback.                                                                            |
| `MONGODB_URI`, `MONGODB_DB`            | The intended environment's existing application database. Use an isolated database locally. Never point local validation at production. |
| `MONGODB_MAX_POOL_SIZE`                | Existing shared pool setting, optional; same default as web.                                                                            |

The Google callback is **`<admin-origin>/api/auth/callback/google`**. The same Google identity
must already be linked in the public application's `accounts` collection. No new User or
Account can be created from admin login. Obtain your own User ID from the public site's
authenticated `GET /api/me` response; do not share session cookies or tokens.

Admin cookies use `admin.authjs.*` names, HttpOnly, host-only and SameSite=Lax; HTTPS uses
Secure cookies. The admin does not share the public site's cookie or cookie domain.
Sessions use the existing collection, but only admin-issued `ctadmin.` tokens are accepted.
The namespace alone grants nothing: a matching, currently authorized database session is
required. Public-site tokens are refused before lookup. An **absolute eight-hour server-side
lifetime** based on `createdAt` cannot be extended by rolling expiry. HTTPS cookies use
`__Host-` names with no Domain attribute. Removing an ID from the server
allowlist denies its next data read even if its session remains valid.

## Deployment preparation — not performed

### Vercel project and database selection

Use a new Vercel project connected to the **whole** `brainGP/draw` repository:
Root Directory `apps/admin`, framework Next.js, Build Command `npm run build`,
default Next.js output, and workspace-aware installation using the root lockfile.
Enable **Include source files outside of the Root Directory in the Build Step**.
The root `npm run build` builds the public website, not admin.

Set `AUTH_URL` to the admin project's exact HTTPS origin and register
`<admin-origin>/api/auth/callback/google` with Google. Do not assume a custom domain
exists or its DNS has been configured. Use a dedicated admin `AUTH_SECRET`.

Set **both** `MONGODB_URI` and `MONGODB_DB` explicitly to the intended environment's
existing application database. The connector's `dbName: MONGODB_DB` overrides the
database path in the URI; if omitted, the shared default is `drawtogether`.
For the existing application's `draw` database, explicitly set `MONGODB_DB=draw`.
`NEW_MONGODB_URI` is not read by either application. Changing a URI does not migrate
users, linked accounts, sessions or artwork. Keep the current working cluster until
a separately approved migration is verified. Preview deployments should use isolated
staging credentials, not inherited production credentials.

Pushes to a connected production branch may also deploy the public website.
Review all included billing and security changes before pushing; creating the separate
admin project is a distinct action. Environment changes require a new deployment.
See [latest local push review and remaining gates](../../docs/PUSH_READINESS.md).

Create a **separate** deployment project/domain with root directory `apps/admin`; use this
workspace's `npm run build` and repository-root workspace installation. The build needs
the monorepo's shared `apps/web/components/ui`, brand, models and pure library files included
outside the project root. Confirm that setting on the hosting platform. Do not deploy a
copy of this folder without its shared source files.

Optional provider monitoring uses dedicated **admin-only** credentials described below;
do not reuse checkout write keys, Redis connection tokens, deploy tokens, CRON_SECRET or
REALTIME_TICKET_SECRET. Provision admin DB credentials with metadata reads
and the explicitly approved audited command writes described in ADMIN_ACTIONS.md; enforce no collection/index
creation privileges and review any additional shared-adapter privileges before rollout.
The admin connector disables `autoCreate` and `autoIndex` in every environment. Existing
collections/indexes are managed through the main application's separately approved process.

Before public exposure: verify provider MFA or an additional access gateway, protected
access logs, host/proxy trust configuration, HTTPS, OAuth callbacks, cookie isolation,
unauthorized requests, allowlist revocation, logout and real database queries in an
isolated staging environment. None is implied by passing fixture tests. Application-level
step-up MFA and a durable administrative audit trail are not implemented.

See [architecture, scope and validation evidence](../../docs/ADMIN_ARCHITECTURE.md).

## Optional read-only monitoring

Without these settings, each provider is explicitly **Not configured**. Credentials stay
server-side. This implementation was tested with fake responses, not against your accounts.
Configure only in the separate admin project; no `.env` values are supplied or changed here.

| Variable                    | Purpose                                                                                                |
| --------------------------- | ------------------------------------------------------------------------------------------------------ |
| `ADMIN_PADDLE_ENVIRONMENT`  | Explicit `sandbox` or `production`; no implicit live default.                                          |
| `ADMIN_PADDLE_READ_API_KEY` | Dedicated Paddle key with only `transaction.read` and `adjustment.read`. Never the checkout write key. |
| `ADMIN_FLY_APP`             | Exact realtime Fly app name.                                                                           |
| `ADMIN_FLY_READ_TOKEN`      | Dedicated read-only, narrowly scoped Fly token; no deploy/SSH/exec permissions.                        |
| `ADMIN_UPSTASH_DATABASE_ID` | The intended Redis database ID, not its hostname or password.                                          |
| `ADMIN_UPSTASH_EMAIL`       | Upstash Developer API account email for Basic authentication.                                          |
| `ADMIN_UPSTASH_API_KEY`     | Dedicated management API key with the narrowest available permissions. Not `UPSTASH_REDIS_REST_TOKEN`. |

## Optional financial actions (off by default)

Refund and cancel stay disabled unless all three are set in the admin deployment. Set them only
after the sandbox runbook passes; see [ADMIN_ACTIONS.md](../../docs/ADMIN_ACTIONS.md).

| Variable                      | Purpose                                                                                      |
| ----------------------------- | -------------------------------------------------------------------------------------------- |
| `ADMIN_PADDLE_ENVIRONMENT`    | Also selects the write account: `sandbox` or `production`.                                   |
| `ADMIN_PADDLE_WRITE_API_KEY`  | Separate write key (prefix must match the environment). Never the read or checkout key.      |
| `ADMIN_PADDLE_WRITES_ENABLED` | Must be exactly `true`. Anything else, or a missing value, keeps refund/cancel switched off. |

Audit and financial-intent storage is provisioned once by a database operator, never by the
running app: `npm run db:provision -w @drawtogether/admin` (dry run), then add `-- --apply`.
Use `-- --apply --audit-only` while financial actions stay off.

Upstash management credentials can have broader capabilities than this GET-only adapter.
Review account permissions and rotation before provisioning them; a read-only application
does not reduce a key's provider-side privileges. If a suitably restricted key is unavailable,
leave monitoring disabled and use the provider console instead.

- Users → **Activity**: last 25 stored canvas-open records for that user, not login/audit
  history or online presence. Existing TTL/retention and indexes are unchanged.
- Billing → **Payments/Refunds**: latest 25 Paddle records scoped to that stored subscription.
  Missing/unbound records never trigger a provider request. Refunds includes adjustments,
  pending approval, approved/rejected refunds and disputes; support-email requests not yet
  submitted to Paddle are not tracked. Manage account opens separately confirmed financial commands.
- **Services**: Fly machine state, reported checks and configured memory; Upstash storage,
  request/bandwidth counters and its raw current-month billing value. Fly runtime memory,
  CPU, actual cost and end-to-end health are **not measured** by these endpoints. Upstash
  billing is not labelled USD or treated as a final invoice without currency/unit evidence.

Provider reads use fixed HTTPS API origins, no redirects, a five-second timeout, streamed
512 KiB response cap and a 30-second per-instance cache with in-flight deduplication.
These are administrative request bounds, not measured F6 production budgets. Each new
observation still checks the admin session/allowlist and per-instance rate limiter first.
The monitoring adapters perform no background polling, automatic provider pagination or writes.
Business/provider commands use the separate audited action boundary. Raw payloads, machine environment variables and provider errors are
never returned to the browser. Provider failures remain explicitly unavailable, never
healthy or an empty successful payment history. See [monitoring design](../../docs/ADMIN_MONITORING.md).
