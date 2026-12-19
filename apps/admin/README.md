# CanvasTogether Admin

A separate Next.js frontend and read-only backend, deployed independently of `apps/web`.
The public application's routes, authentication and canvas writes are unchanged.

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

Do not configure Paddle, Redis, Fly credentials, CRON_SECRET or REALTIME_TICKET_SECRET for
admin; it does not call those services. Provision admin DB credentials with metadata reads
and only the Auth.js session lifecycle writes they require; enforce no collection/index
creation privileges and review any additional shared-adapter privileges before rollout.
The admin connector disables `autoCreate` and `autoIndex` in every environment. Existing
collections/indexes are managed through the main application's separately approved process.

Before public exposure: verify provider MFA or an additional access gateway, protected
access logs, host/proxy trust configuration, HTTPS, OAuth callbacks, cookie isolation,
unauthorized requests, allowlist revocation, logout and real database queries in an
isolated staging environment. None is implied by passing fixture tests. Application-level
step-up MFA and a durable administrative audit trail are not implemented.

See [architecture, scope and validation evidence](../../docs/ADMIN_ARCHITECTURE.md).
