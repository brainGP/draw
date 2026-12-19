# Admin, payment and source-security push review

Review date: 2026-12-19. Baseline: `main`,
`0ace663b1991ebcc94ca1b6be7fbd8bf60816691`, 8 modified tracked files,
52 untracked files, nothing staged. No staging, commit, push or deployment was performed.

## Scope and preservation

The pending work contains three intentional, related areas, not just an admin folder:

- Admin: all `apps/admin` source, tests, browser fixture and instructions;
  root workspace scripts, lockfile, `.prettierignore`, README and admin architecture.
  Admin imports shared web UI, models, environment validation and auth adapter.
- Payment: Paddle API redirect/portal restrictions, webhook admission transaction,
  `admission.ts`, integration tests, three service-free security test files,
  `vitest.security.config.mts` and the web `test:security` script.
- Source/CI security: `.github`, `SECURITY.md`, the source-check script and tests,
  root security scripts and `docs/SECURITY_HARDENING.md`.

Keep each implementation with its callers, tests and script dependencies. In particular,
the root security workflow invokes both admin and payment security tests; omitting either
would break CI. A split into separate commits requires deliberate script/workflow ordering.
Do not blindly stage a directory or all files. Review the exact staging manifest first.
The initial review added deployment guidance and this report. A subsequent user-supplied
Terminal build exposed misleading admin error logs, leading to the narrowly scoped
framework control-flow correction recorded below.

Never include environment files, secrets, `.next`, node_modules, caches, screenshots or
test results. `next-env.d.ts` is the conventional Next.js type reference file, not a secret;
the existing web application also versions that reference. It must not be confused with
the generated `.next/types` output it references.

## Current validation evidence

Node `26.13.1`, npm `11.20.0`. Commands ran from the repository root.

| Command | Result |
| --- | --- |
| `env -u REALTIME_TICKET_SECRET npm run test:security` | PASS: 2 source-check controls, 13 payment tests, 32 admin tests. Service-free; mocked payment/session boundaries. |
| `env -u REALTIME_TICKET_SECRET npm run check:admin` | PASS: admin typecheck, lint, formatting and 32 tests. |
| `env -u REALTIME_TICKET_SECRET npm run typecheck` | PASS: web, engine, realtime and admin. |
| `env -u REALTIME_TICKET_SECRET npm run lint` | PASS: configured web, engine and admin scopes. |
| Full check below | PASS, exit 0: source scan, all configured typechecks/lint/format, web 880, engine 395, realtime 34, admin 32 tests; 1,341 total, none failed/skipped. |
| `env -u REALTIME_TICKET_SECRET npm run test:admin:browser` | Initial sandbox launch blocked by macOS Mach port permissions; authorized retry PASS in Chromium 160, Firefox 162 and WebKit 27.2 at 1440px and 390px. Presentation fixtures only. |
| `env -u REALTIME_TICKET_SECRET npm run build:admin` | BLOCKED: exit 1 in both normal and elevated execution, Turbopack CSS worker port binding `Operation not permitted (os error 1)`. No bundler/config bypass. |
| `env -u REALTIME_TICKET_SECRET npm run build` | BLOCKED: initial run could not fetch Google Fonts; authorized network retry reached the same Turbopack CSS-worker port-binding EPERM (exit 1). Legal identity prebuild check passed; production build did not. |
| `git diff --check` | PASS at review time. |

The full check used cached MongoDB 8.2.6 and fresh throwaway local replica sets/Redis:

```sh
env -u REALTIME_TICKET_SECRET -u TEST_REDIS \
  MONGOMS_VERSION=8.2.6 \
  MONGOMS_SYSTEM_BINARY=/Users/brian/.cache/mongodb-binaries/mongod-arm64-darwin-8.2.6 \
  MONGOMS_RUNTIME_DOWNLOAD=false \
  REDIS_SERVER_BIN=/opt/homebrew/bin/redis-server npm run check
```

Local test evidence includes the existing payment rollback and concurrent-reservation
regressions using actual throwaway MongoDB transactions. All Paddle responses are fake;
this is not Paddle sandbox end-to-end evidence. No production connections were made.

The unchanged allocation profiler passed in this full run. Earlier failures remain evidence
of an unresolved measurement/reliability gate; one pass does not establish zero allocation,
absence of a leak, or a stable resolution. No profiler assertions or settings changed.
Node emitted existing localStorage and module-type warnings; these were not hidden.

Raw local log: `/tmp/canvastogether-push-review-KtIlyn/check.log`.
Web build retry log: `/tmp/canvastogether-push-review-KtIlyn/web-build.log`.
Original file hashes: `/tmp/canvastogether-push-review-KtIlyn/baseline.json`.
Browser artifacts: `/var/folders/__/9_w8pwyd61v9f8rp6__dcn7c0000gn/T/canvastogether-admin-uhZzgt`.
These temporary local files are not repository artifacts or portable CI evidence.

## Remaining gates

1. Run the unchanged admin and web production builds in a normal macOS Terminal or
   isolated CI where Turbopack's worker can bind its internal port. Preserve full logs
   and exit codes. Do not substitute another bundler and call the original build passed.
2. Use an isolated staging database for real Google OAuth, admin/public cookie isolation,
   unauthorized access, logout, allowlist revocation and absolute session expiry checks.
   Fixture tests do not establish these deployed behaviors.
3. Admin and web must select the same intended database. Locally they currently select
   different database names and share an Auth secret; correct the operator-managed admin
   environment before using it. Use a dedicated admin secret, not a public-site rotation.
   Environment files were inspected in redacted form and left unchanged.
4. Verify least-privilege DB credentials, Google MFA/access gateway, protected access logs,
   exact callback origins and GitHub rules/checks. No application step-up MFA or durable
   admin audit trail is implemented. This dashboard remains metadata-only/read-only apart
   from its auth session lifecycle.
5. Before paid release, exercise real Paddle sandbox checkout, cancellation, refund,
   concurrent checkout and retry/reconciliation flows. New unbound paid subscriptions
   intentionally get retryable rejection and need an operator support process.
6. F6 production budgets remain unmeasured. This review is not a production-capacity claim.

The source/integration gates above are green in this run. Build verification and deployed
security/payment acceptance remain open; this is not unconditional push/deployment approval.

## Completion check

All 60 pre-existing modified/untracked files were fingerprinted before edits. Intentional
changes are `apps/admin/README.md` (deployment/database guidance),
`apps/admin/app/api/admin/route.ts` and `apps/admin/test/service.test.ts` (correction below).
The other 57 files retain their exact SHA-256 fingerprints. This report is the only added
repository file. No package manifests/lockfiles, environment values, billing limits or
production configuration were changed by this review. Nothing is staged. Generated ignored
build/test caches remain local and are excluded from the intended commit.

## Follow-up: Terminal build evidence and prerender error handling

The owner supplied normal macOS Terminal output showing successful admin compilation,
TypeScript, all 6/6 pages and final optimization, plus successful web compilation,
TypeScript, all 39/39 pages and final optimization. This resolves the earlier environment
block for the **pre-correction** source. It is user-supplied evidence, not an agent-executed
build. The output did not explicitly print shell exit codes.

Admin emitted two generic `admin read failed` logs while prerendering. Their underlying
exception details were not logged, so the exact cause cannot be proven from those logs.
Source review confirmed that the API catch swallowed Next.js framework control-flow
exceptions from `req.url` or request-time session reads and converted them to logged 500s.
Installed Next.js guidance requires `unstable_rethrow(err)` before application handling.
The route now calls that public API at the top of its catch. Normal authorization responses,
redacted database-failure logging and request IDs are unchanged.

Two focused regressions exercise the real installed `DynamicServerError` and the installed
Cache Components prerender-interruption digest from a throwing request-URL getter. Both
must propagate without a failure log or data connection. Existing tests still require actual
application/database errors to return redacted 500 responses. The focused service test
file passed **15/15**, exit 0. The installed Next.js internal class/digest are used in tests
only; application code imports the public `next/navigation` API.
After the correction, `env -u REALTIME_TICKET_SECRET npm run check:admin` passed with
typecheck, lint, formatting and **34/34 tests across seven files**, exit 0;
`git diff --check` also passed.

The earlier full-suite result remains 1,341 for its original run; do not silently count the
two new tests as part of that old run. The owner subsequently supplied a fresh normal-Terminal
admin build after the correction: compilation, TypeScript, 6/6 pages and final optimization
completed, with no `admin read failed` logs in that output. This closes the source build
verification gate using user-supplied evidence; explicit shell exit codes were not printed.
Web application source was not changed by the follow-up. Source is ready to commit/push
with the documented limitations; actual OAuth, deployed security/payment acceptance and
F6 production measurements remain separate gates. Push may trigger connected Vercel builds.
