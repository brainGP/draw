# Paid release checklist — owner sign-off required

No production operation is authorized by this document. Repository configuration is not proof
that a schedule, notification destination, key permission or deployment is active.

## Legal and build

- [ ] Owner fills `LEGAL_ENTITY.name`, `.address`, `.governingLaw` in
      `apps/web/lib/site/legal.ts` and supplies `CONTACT_EMAIL` privately. No invented identity.
- [ ] Owner/legal reviewer approves Terms, Privacy and the **30-day** refund policy for target
      markets. Deletion immediately cancels Pro and can pause for unsettled payments/provider failure;
      it does not itself refund a payment. Plan expiry alone preserves artwork.
- [ ] Standard `npm run build` passes the identity gate after those fields are supplied.
- [ ] Confirm Vercel project root `apps/web` and standard npm build command (do not bypass prebuild).

## Paddle dashboard — SANDBOX first

In `sandbox-vendors.paddle.com` (never the live dashboard for this validation):

- [ ] Catalog: Pro product; $5 USD monthly and $48 USD yearly prices, no trial. Verify IDs against
      the sandbox-only `.env.local`; do not paste keys into logs/chat.
- [ ] Checkout settings: point the sandbox default payment link to the permitted sandbox/local
      checkout URL ending `/pay`. Verify which localhost/tunnel URLs Paddle accepts in the account.
- [ ] Developer tools > Authentication: server API key with these minimum permission checkboxes:
      **Transactions Write (`transaction.write`)**, **Subscriptions Write (`subscription.write`)**,
      **Customer portal sessions Write (`customer_portal_session.write`)**.
      Write includes the corresponding read; effective read permissions below are required too.
- [ ] Separate **sandbox client-side token** (`test_…`); do not put the API key in browser settings.
- [ ] Developer tools > Notifications: sandbox destination ending `/api/billing/paddle/webhook`,
      API version 1, with **all 13 events** checked: - [ ] `subscription.created` - [ ] `subscription.activated` - [ ] `subscription.updated` - [ ] `subscription.past_due` - [ ] `subscription.paused` - [ ] `subscription.resumed` - [ ] `subscription.canceled` - [ ] `subscription.trialing` - [ ] `subscription.imported` - [ ] `adjustment.created` - [ ] `adjustment.updated` - [ ] `transaction.created` - [ ] `transaction.updated`
- [ ] Store this destination's webhook signing secret in sandbox `.env.local` privately.
- [ ] Test real notification delivery, signature rejection and retries. A simulator/signed local
      fixture is not proof of an actual purchase or provider-to-local delivery.

| Application request                                                  | Purpose                                             | Required permission                     |
| -------------------------------------------------------------------- | --------------------------------------------------- | --------------------------------------- |
| `POST /transactions`                                                 | Checkout creation                                   | `transaction.write`                     |
| `GET /transactions/{id}`                                             | Resume/read pending checkout                        | `transaction.read` (included in write)  |
| `PATCH /transactions/{id}`                                           | Cancel unpaid checkout / change interval / deletion | `transaction.write`                     |
| `GET /subscriptions/{id}`                                            | Confirm provider state; obtain portal customer ID   | `subscription.read` (included in write) |
| `POST /subscriptions/{id}/cancel` with `effective_from: immediately` | Refund/deletion cancellation                        | `subscription.write`                    |
| `POST /customers/{id}/portal-sessions`                               | Manage/cancel and invoices                          | `customer_portal_session.write`         |

The optional sandbox preflight also uses `GET /transactions?per_page=1` and
`GET /subscriptions?per_page=1`, covered by the read permissions above. It cannot prove write
permissions. Webhook ingestion uses HMAC, not an API-key scope. The app does not call customer
read, catalog, adjustments/refund creation, notification-management or event-replay APIs, so do
not broaden the runtime key for those. Refunds are requested/approved in Paddle, not created by
this app. Dashboard operator permissions for refunds are separate from this server key.

`transaction.completed` is observable in Paddle but not required by the app handler; the two
transaction events above recover its durable checkout ID. Subscribe to every listed supported
subscription event even though the current catalog has no trial.

## Scheduler and cancellation recovery

- [ ] `apps/web/vercel.json` contains `0 19 * * *` -> `GET /api/cron/maintenance`:
      daily 19:00 UTC / next-day 03:00 Asia/Ulaanbaatar. This fits daily cron intervals on Hobby
      and paid plans; it does not certify the account's commercial-use entitlement or function limits.
- [ ] Owner privately sets a strong `CRON_SECRET` (at least 16 header-safe characters) for the
      intended deployment. Vercel automatically sends `Authorization: Bearer <CRON_SECRET>`.
- [ ] After a separately approved deployment, verify the scheduler entry is enabled, actually
      invokes the current deployment, returns 2xx and logs maintenance counts/errors.
      **Not performed here.** Cron jobs do not run automatically in local development.
- [ ] Verify existing lease/batch/deadline behavior and monitor `errors` plus pending provider
      cancellations. Daily cron is a fallback, not an immediate cancellation SLA. Hobby has
      coarse timing; missed invocations/failed calls need alerts and an operator retry plan.
- [ ] If faster retries are required, use a plan permitting that cadence or a separately approved
      external scheduler sending the identical Bearer header. Do not add a second overlapping
      scheduler or expose the secret in a URL. The existing lease remains the concurrency guard.
- [ ] Confirm daily route duration/quota fits the actual plan and worst-case unfinished batch.
- [ ] Future-period `syncBilling` gaps and provider-wide historical reconciliation remain separate
      follow-ups; adding this schedule does not implement them.

## Evidence gates

- [ ] Complete [sandbox runbook](docs/PADDLE_SANDBOX_RUNBOOK.md), including real provider state checks.
- [ ] Build realtime Docker image from root and verify health + authenticated WebSocket locally:
      `node --experimental-strip-types apps/realtime/scripts/docker-smoke.mjs`.
      Requires an installed/running **local** Docker engine; remote contexts are refused. The
      helper builds the root-context image, starts disposable local Redis/app containers,
      checks health and a signed room ticket/hello, then removes only its fixture containers.
      Image/build caches remain. This is not a Fly/Upstash capacity test.
- [ ] Run **`env -u REALTIME_TICKET_SECRET npm run check`** and the two Plan browser regressions.
- [ ] Review/stage only intended files after explicit approval. Suggested message:
      `fix: harden billing lifecycle and wire maintenance scheduling`.
- [ ] Before any later live activation, separately verify seller eligibility/payouts, domain,
      live catalog/prices/keys, tax/consumer requirements, Redis TCP/TLS database/prefix,
      ticket secret, WSS/CSP/origins, Atlas indexes/backups and Fly/Vercel configuration.
      F6 production budgets/capacity remain NOT VERIFIED by local tests.

Sources, checked 2026-12-17:
[Paddle permission model](https://developer.paddle.com/api-reference/about/permissions/),
[portal session](https://developer.paddle.com/api-reference/customer-portals/create-customer-portal-session/),
[immediate cancellation](https://developer.paddle.com/api-reference/subscriptions/cancel-subscription/),
[Vercel cron authorization](https://vercel.com/docs/cron-jobs/manage-cron-jobs),
[Vercel cadence limits](https://vercel.com/docs/cron-jobs/usage-and-pricing).

## Admin actions (separate admin deployment)

- [ ] Database operator runs `npm run db:provision -w @drawtogether/admin` against the intended
      database (dry run), then `-- --apply --audit-only`. Without `adminaudit`, every admin
      change refuses with "storage must be provisioned"; nothing is changed.
- [ ] Review the admin DB user's expanded write privileges listed in `docs/ADMIN_ACTIONS.md`.
- [ ] Keep `ADMIN_PADDLE_WRITES_ENABLED` unset in production. Before enabling: complete the
      sandbox runbook, provision `adminpaymentoperations` (`-- --apply` without `--audit-only`),
      create a separate write key with only the five listed permissions, then in sandbox verify
      refund request -> approval -> webhook revoke -> cancellation, and a period-end cancel.
- [ ] After any `held`, `sending` or `uncertain` financial row, check that transaction or
      subscription in Paddle before doing anything there. The admin never resends.

## CanvasTogether domain transition

Public brand: **CanvasTogether**; canonical origin: **https://canvastogether.com**.

Use these exact public production URLs in provider dashboards (this is a checklist, not
evidence that the remote settings have been changed):

| Setting                                                                        | URL                                                                                                           |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| Web `AUTH_URL` / Google JavaScript origin                                      | `https://canvastogether.com`                                                                                  |
| Google callback                                                                | `https://canvastogether.com/api/auth/callback/google`                                                         |
| Facebook callback                                                              | `https://canvastogether.com/api/auth/callback/facebook`                                                       |
| Apple return URL                                                               | `https://canvastogether.com/api/auth/callback/apple`                                                          |
| Paddle live default payment link, after domain approval and sandbox acceptance | `https://canvastogether.com/pay`                                                                              |
| Paddle live notification destination, after sandbox acceptance                 | `https://canvastogether.com/api/billing/paddle/webhook`                                                       |
| Terms / Privacy / Refund policy                                                | `https://canvastogether.com/terms`, `https://canvastogether.com/privacy`, `https://canvastogether.com/refund` |
| Public sitemap                                                                 | `https://canvastogether.com/sitemap.xml`                                                                      |

Paddle sandbox keeps its isolated sandbox/staging URL and signing secret. Setting these
URLs does not migrate a catalog, approve a Paddle domain, verify a business or enable live
payments. Reuse any existing correct live notification destination/secret; never recreate
it just to update the domain. Admin has a separate origin and OAuth callback.
Legal identity/address were supplied by the owner (Bat-Orgil, Mongolia) on 2026-12-18.
The build guard remains active; a successful build is not merchant or legal approval.

- [ ] Owner connects/verifies `canvastogether.com` in Vercel/DNS and HTTPS; optionally redirect
      `www.canvastogether.com` to the primary domain. No domain registration/ownership was verified here.
- [ ] Before rollout, verify OAuth callback/domain settings for Google, Facebook and Apple;
      Paddle checkout default payment link `/pay`, approved domain, and webhook URL on the new domain.
- [ ] Update external provider app display names and account-managed branding to CanvasTogether.
- [ ] Deploy the reviewed Fly origin allowlist only with separate approval. Source accepts the new
      primary/www origins and temporarily keeps the old Vercel alias so existing tabs still work.
- [ ] Verify `REALTIME_URL`, CSP and shared ticket secret still point to the existing realtime service.
      Fly app `drawtogether`, workspace scopes, Redis keys, MongoDB/IndexedDB names and stored artwork
      identifiers are intentionally retained. Renaming these is a separate migration, not branding.
- [ ] Confirm live canonical links, sitemap, manifest, social cards and room invitations on the new
      domain after a separately authorized deployment. Source/build evidence alone is not deployment proof.

**Local artwork during domain migration:** browser IndexedDB, cookies and queued edits are
origin-scoped. Keeping the database name does not transfer offline artwork from the old Vercel
origin to canvastogether.com. Do not force-redirect the old origin or clear its storage. Keep it
working while users sync pending drawings or export backups, then verify their canvases after
sign-in on the new domain. A cross-origin offline-data migration was not implemented here.
