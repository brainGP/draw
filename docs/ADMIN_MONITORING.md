# Admin read-only operational monitoring

**Subsequent update:** [Audited admin actions](ADMIN_ACTIONS.md) adds a separate mutation boundary.
This document describes the monitoring adapters; their GET-only contract remains unchanged.

## Approved scope

The owner selected **activity, billing/refund and service health monitoring first**, with
API-based infrastructure usage/cost reads and credentials to be configured separately.
Profile edits, grants, bans, deletes, refunds, cancellations, deploys and infrastructure
changes are excluded. No schema, index, migration, entitlement, canvas/epoch or package
dependency change is required. The public app and its payment webhook remain unchanged.

This supplements the original seven-section admin architecture. The current UI has eleven
sections: Overview, Users, Canvases, Rooms, Billing, Payments, Refunds, Activity, Services,
Maintenance and Security. Existing architecture/security reports retain their historical
validation records; their original statements of no provider access describe that version.

## Data flows

Every dashboard/API entry calls the existing request-time admin session + User ID allowlist,
then the per-instance read limiter, then validates filters. No credential or URL supplied by
the browser selects a provider origin, account, token or subscription ID.

| View | Source and bounds | Meaning and limitations |
| --- | --- | --- |
| Activity | `ProjectOpen` for one exact account ID; existing `(userId, openedAt, projectId)` index; latest 25, 2,500ms query deadline | Last-open record per user/canvas, overwritten on later opens and subject to existing TTL. Not a complete event/audit/login log, current permission check or live presence. |
| Billing | Existing subscription metadata with provider-event/local-update timestamps | Local entitlement evidence, never calculated revenue. Existing owner gate and webhook behavior unchanged. |
| Payments | Exact local subscription ID → stored Paddle binding → GET transactions filtered by that provider subscription | Up to 25 latest provider records. Amounts retain exact integer minor units and currency; display uses currency precision and BigInt, never floating-point money arithmetic. No revenue aggregation or currency mixing. |
| Refunds | Same local binding → GET adjustments filtered by subscription | Includes refund, credit/dispute statuses, with pending/rejected distinguished from approved. Not an intake queue for email requests. No money movement or cancellation. |
| Fly.io | Configured app → GET Machines list, at most 25 | State/checks/configured memory only. Idle stopped is not labelled an outage. CPU/RSS/latency/cost not inferred. |
| Upstash | Configured database → GET Developer API stats | Monthly requests, bandwidth, storage and raw monthly billing value. Missing/nonfinite values stay unknown; cost currency/unit and final invoice are not inferred. No Redis data command, MONITOR, key scan or realtime probe. |

Activity and provider observations intentionally use a bounded latest-record window;
their cursor is rejected instead of pretending MongoDB `_id` pagination works for them.
Use Paddle for full accounting history. For a response with more records, the UI tells the
operator; external next URLs are never followed. A missing monitoring configuration is
distinct from a provider access failure or an actual empty successful response.

## Provider boundary and resource ownership

- APIs use dedicated admin configuration, fixed HTTPS hostnames, GET only, bearer or
  Basic authorization exclusively server-side and `redirect: error`.
- Five-second request timeout includes body reads. Responses are byte-counted as streamed;
  oversized, non-JSON, wrong-scope or unassessable payloads are rejected without exposing
  raw content. Non-2xx bodies are canceled, never logged or returned. HTTP errors receive
  a sanitized access/unavailable message.
- Per-instance cache lasts 30 seconds, deduplicates in-flight requests and has at most 64
  keys. Keys hash URL + credential so rotation cannot reuse an old credential's response.
  Cache hits do not skip authorization. No shared client cache or `use cache` stores
  sensitive admin DTOs. These are operational request limits, not measured F6 budgets.
- Only explicit display fields cross the server boundary. Machine config/environment,
  provider customer/address/custom data and credentials do not. Tables use existing
  React escaping, responsive scroll regions, controls and design tokens.
- Fly and Upstash observations are independent; a failure in one does not imply health
  or failure of the other. Provider status is not end-to-end HTTP/SSE/WebSocket evidence.

## Setup and operational decisions

See `apps/admin/README.md` for exact environment variable names. Configure credentials
in the separate admin Vercel project, first against isolated staging/sandbox resources.
Never grant a checkout write key or Fly deploy token just to display metrics. Upstash uses
email/API-key Basic authentication for its management API, not the Redis REST token;
provider-side scope restrictions must be checked separately. Leave disabled if a suitable
credential cannot be provisioned.

Fly spend and runtime resource graphs are not available from the implemented Machines
list. An authenticated Prometheus/billing integration is future work, with endpoint,
permissions, retention and cost semantics to be approved first. Support refund intake and
admin edits require their own durable audit, roles/step-up, idempotency, conflict handling
and confirmation design. They are not represented by fake enabled controls.

## References

- [Paddle list transactions](https://developer.paddle.com/api-reference/transactions/list-transactions/)
- [Paddle list adjustments](https://developer.paddle.com/api-reference/adjustments/list-adjustments/)
- [Paddle adjustment status behavior](https://developer.paddle.com/webhooks/adjustments/adjustment-updated/)
- [Fly Machines API](https://docs.fly.io/api/machines)
- [Fly access token scoping](https://docs.fly.io/security/tokens)
- [Upstash database stats](https://upstash.com/docs/devops/developer-api/redis/get_database_stats)
- [Upstash Developer API authentication](https://upstash.com/docs/devops/developer-api/authentication)

Live provider API responses, deployed OAuth and infrastructure state have not been verified
by this implementation. No external provider/service or production database was contacted.

## Validation record

Baseline `main`, `18909ed24f52ca30e27f62e6f90c9337ec5a21f8`, initially clean.
No commit/push/deployment or environment changes were performed for this enhancement.

| Command | Evidence |
| --- | --- |
| `env -u REALTIME_TICKET_SECRET npm run test -w @drawtogether/admin -- test/provider-read.test.ts test/service.test.ts test/policy.test.ts` | PASS: 33 tests in three files at that iteration; not the final total. |
| `env -u REALTIME_TICKET_SECRET npm run check:admin` | Final PASS, exit 0: typecheck, ESLint, formatting, 51 tests in eight files. Includes 17 new tests relative to the prior 34-test admin suite. |
| `env -u REALTIME_TICKET_SECRET npm run test:admin:browser` | Initial sandbox launch failed with macOS Mach port permission denial. Authorized retry PASS: Chromium 160, Firefox 162, WebKit 27.2, at 1440px and 390px; navigation Users→Activity, Billing→Refunds, Services, status rendering, escaping and containment. Presentation fixtures only, no real API/auth/database. |
| Full root check with isolated local services below | Exit 1. Source scan, all typechecks, lint and formatting PASS. Web 880 PASS, engine 394 PASS/1 FAIL, realtime 34 PASS, admin 51 PASS. No skipped tests reported. |
| `env -u REALTIME_TICKET_SECRET npm run build:admin` | BLOCKED, exit 1: Turbopack CSS worker port binding `Operation not permitted (os error 1)`, including authorized elevated retry. No build/config/bundler workaround. |
| `git diff --check` | PASS. |

The root-check engine failure is the unchanged `test/predict.test.ts`, `InkPredictor >
allocates nothing per sample (P3)`: **10,880 sampled bytes** against its existing zero
assertion. No predictor/engine source, assertion, filter or profiling configuration changed.
It is not attributed to the admin code, and this result alone does not establish a leak.
The failure was retained, not rerun selectively until green.

Initial validation caught an ES2017-target incompatibility with a BigInt literal; using
the existing runtime's `BigInt(10)` constructor resolved it without target/config changes.
A subsequent formatting check found the newly edited test file; that file was formatted,
then the final admin gate passed. Earlier failed checks are not presented as passing runs.

```sh
env -u REALTIME_TICKET_SECRET -u TEST_REDIS \
  MONGOMS_VERSION=8.2.6 \
  MONGOMS_SYSTEM_BINARY=/Users/brian/.cache/mongodb-binaries/mongod-arm64-darwin-8.2.6 \
  MONGOMS_RUNTIME_DOWNLOAD=false \
  REDIS_SERVER_BIN=/opt/homebrew/bin/redis-server npm run check
```

Local throwaway replica sets/Redis are the existing web/realtime test infrastructure;
the new admin tests remain service-free with fake provider responses. Logs are outside
the repository: `/tmp/canvastogether-admin-monitoring-check.log`,
`/tmp/canvastogether-admin-monitoring-build.log` and
`/tmp/canvastogether-admin-monitoring-build-retry.log`. Browser fixtures/screenshots:
`/var/folders/__/9_w8pwyd61v9f8rp6__dcn7c0000gn/T/canvastogether-admin-p3TVrr`.

Required next evidence: normal-Terminal admin build for this revision, isolated staging
activity-query behavior/index availability, actual least-privilege provider credentials and
response shapes, live OAuth/cookie/access-policy acceptance and operator confirmation of
Upstash billing currency/unit. F6 production resource budgets remain unmeasured. Earlier
successful builds or provider pings do not validate this new revision or these integrations.

## Changed-file inventory

Modified:

- `apps/admin/README.md`
- `apps/admin/components/admin-dashboard.tsx`
- `apps/admin/lib/admin/query.ts`
- `apps/admin/lib/admin/service.ts`
- `apps/admin/lib/admin/types.ts`
- `apps/admin/scripts/browser-check.mjs`
- `apps/admin/test/policy.test.ts`
- `apps/admin/test/presentation.test.ts`
- `apps/admin/test/service.test.ts`
- `docs/ADMIN_ARCHITECTURE.md`

Added:

- `apps/admin/lib/admin/finance.ts`
- `apps/admin/lib/admin/infrastructure.ts`
- `apps/admin/lib/admin/provider-read.ts`
- `apps/admin/test/provider-read.test.ts`
- `docs/ADMIN_MONITORING.md`
