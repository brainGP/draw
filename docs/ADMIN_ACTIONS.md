# Audited admin actions

This supersedes the read-only scope in the initial admin design/monitoring reports.
Monitoring remains read-only; business commands use a separate POST boundary. No production
credentials, collections, indexes, payments or deployment settings were configured by this change.

## Available commands

Open Users → Manage (or Billing → Manage account). Changes are explicit commands, not a
MongoDB document editor. Rooms → Manage has a separate room-ending command.

| Command | Result / boundary |
| --- | --- |
| Profile update | Name and validated username only. Existing usernames cannot be cleared. Active room participant/request display names change in the same transaction; ended signatures stay intact. Email, roles and artwork cannot be edited. |
| Revoke sessions | Deletes existing web/admin sessions for the selected account. Does not ban new sign-ins or forcibly close already-open realtime connections. Revoking your own sessions requires signing in again. |
| Grant Pro | A new manual `pro_monthly` entitlement period, starting at decision time and ending at the explicitly supplied future UTC timestamp. No charge or renewal. Uses the existing subscription writer/owner gate. |
| Revoke grant | Only the specified manual subscription record belonging to the selected account. Other manual/legacy/paid periods remain effective. No provider subscription can be revoked through this command. |
| End room | Unexpired room only, compare-and-set on revision, normal game results and viewer permissions in the same audited transaction. Artwork is preserved; expired/unknown expiry never refreshed. |
| Cancel Paddle renewal | Separate confirmation `CANCEL sub_…`. Schedules cancellation at period end; already-canceled/already-scheduled is recognized. Local entitlement follows verified webhooks. Paused or otherwise unsupported provider states require operator review; no hidden immediate cancellation. |
| Full Paddle refund | Separate confirmation `REFUND txn_… USD 500` (currency/minor-unit total must match). Server verifies local subscription ownership, provider customer/subscription/transaction linkage, completed status, one known captured payment within 30 days, exact total/currency and no existing adjustment. Requests full refund only. Approval/rejection and entitlement revocation/cancellation follow existing verified webhook/outbox handling. |

Financial forms are on the selected user's Manage screen. Copy the local manual grant ID
from Billing; the `sub_` ID is in Billing's Paddle subscription column; `txn_` IDs and the exact
refund total in minor units (the Amount column's `(500 minor units)`) come from subscription-scoped Payments.
Users → Admin actions lists the committed commands for that account. No API key,
customer email or browser-supplied owner identity can select a financial account.

## Authentication and concurrency

- Existing linked Google identity, dedicated admin-issued session and server User ID allowlist.
- Same-origin POST + Fetch Metadata check, JSON only, streamed 8 KiB command bound.
- Strict per-command schema rejects unknown properties/mass assignment.
- All writes require a sign-in within 15 minutes, a 10–500 character reason and typed target ID.
  This is a freshness guard, **not MFA** or two-person approval. All allowlisted admins have
  the same commands; narrower operator roles and durable page/failed-attempt auditing are not implemented.
- The transaction rechecks session, freshness and allowlist on every attempt. Writing the
  actor session conflicts with concurrent revocation; entitlement changes use the existing owner gate.
- Stale User.updatedAt or Room.rev is rejected. At most three transaction callback attempts;
  snapshot reads, majority writes, bounded commit time. No external call in a retried transaction.
- Immutable committed audit row and business changes commit/rollback together. Audit UUID
  binds actor + complete command hash. Reusing that UUID for different contents is refused.
- UI retries unchanged forms with the same UUID. Successful commands lock sibling forms until
  reload; switching target/version remounts them. Do not close an interrupted form before retrying.
- Per-instance rate guard is not a distributed WAF/capacity guarantee.

## Storage provisioning — separate operator approval required

The connector has autoCreate/autoIndex disabled in every environment. This task does **not**
run production DDL. Before enabling commands, an authorized database operator must explicitly
provision `adminaudit` and, for financial actions, `adminpaymentoperations` in the intended
application database. Missing storage fails closed before any business change/provider call.

Declared indexes for review: `adminaudit` intrinsic unique string `_id` (command UUID),
`{createdAt:-1,_id:-1}` for latest audit reads; `adminpaymentoperations` intrinsic unique string
`_id` (environment:action:transaction/subscription) and unique `{operationId:1}` for reconciliation.
Existing User username uniqueness and billing indexes remain required and unchanged.
Do not create these from an HTTP request or grant runtime DDL privileges. The operator script
`npm run db:provision -w @drawtogether/admin` reports what is missing (dry run); `-- --apply`
creates only missing collections/indexes, `--audit-only` skips the financial collection, and the
production database name `draw` is refused without `--allow-db=draw`.

Dedicated admin DB credentials now need narrowly scoped writes for approved commands:
Users name/username/billing-owner-gate, Sessions, Room lifecycle/name metadata, Project
collaborator roles/grants, Subscriptions through the existing billing writer, audit inserts,
and financial intent insert/state updates. The application explicitly selects fields; DB
collection privileges alone cannot enforce that field-level contract. Existing read/session-only
credentials will correctly fail rather than bypass audit. No CanvasDoc/CanvasUpdate/recovery
byte access is needed. Evaluate these expanded privileges before deploying.

Audit/financial history is not automatically deleted. No retention period or production F6
budget is invented here; define legal/operational retention separately before unbounded use.

## Dedicated Paddle financial configuration

No environment file was edited. Configure only in the admin deployment after sandbox acceptance:

- `ADMIN_PADDLE_ENVIRONMENT=sandbox` or `production` matching the intended DB/provider account.
- `ADMIN_PADDLE_WRITE_API_KEY`: **separate** key, matching sandbox/live prefix. Minimum permissions:
  `subscription.read`, `subscription.write`, `transaction.read`, `adjustment.read`, `adjustment.write`.
- `ADMIN_PADDLE_WRITES_ENABLED=true`: explicit opt-in; absent/false fails closed. Keep disabled
  in production until sandbox E2E, business verification and explicit live activation approval.
- The existing `ADMIN_PADDLE_READ_API_KEY` remains monitoring-only and is never used for writes.
- Fixed Paddle HTTPS origins, no redirects, ten-second request timeout and 512 KiB response bound.
  These are adapter safeguards, **not measured F6 production budgets**.

No key grants live access by itself until the enable flag is set. No live provider calls were
made in implementation/tests. Dashboard permission provisioning is a separate operator action.

## Financial intent and uncertain outcomes

The audit transaction commits a durable intent before a provider request. One resource slot per
transaction refund/subscription cancellation prevents another UUID or another instance sending
again. An atomic `ready → sending` claim selects one sender; SDK/provider retries are not enabled.

- `ready`: durable intent, not sent; retrying the identical authenticated command can claim it.
- `sending`: process may have stopped after submission. **Never automatically resend.**
- `submitted`: refund response recorded (may still be pending/rejected). Not proof of refund approval.
- `confirmed`: cancellation scheduled/already canceled; not a local entitlement write.
- `held`: an eligibility/ownership/amount/adjustment check failed **before** any POST, so Paddle
  received nothing from this operation. Slot frozen; check the transaction in Paddle before acting there.
- `uncertain`: the POST may have reached Paddle (timeout, lost or invalid response, recording failure);
  slot frozen.

Paddle does not offer arbitrary client-supplied idempotency keys. Therefore sending/uncertain
is deliberately unavailable for automatic retry. Admin actions shows provider operation state/ID;
Refunds/Payments shows provider evidence separately. After a crash or uncertain result, an operator
must inspect the exact provider transaction/subscription and adjustments in the matching account,
then follow a separately reviewed reconciliation procedure. No reset/retry button or automatic
slot deletion is provided. Failed eligibility checks are held (`held`) too, but are labelled
separately because nothing was sent. Provider edits
outside this app remain possible; the provider is authoritative, not this intent table.

Refund approval is never fabricated. The existing public webhook revokes on approved refunds
and schedules immediate cancellation via its durable cancellation outbox. Verify approved refund
→ revoke → actual cancellation in sandbox before live activation; fake API tests do not prove delivery.

## Validation boundaries

- Service-free route/schema/presentation tests: auth/origin/body/retry/error contracts.
- `npm run test:integration -w @drawtogether/admin`: a new isolated MongoDB replica set only;
  real commit/rollback/concurrent command execution, fake Paddle responses, no Redis/live account.
- `npm run test:admin:browser`: real Chromium/Firefox/WebKit, desktop/mobile, intercepted fixtures;
  confirms typed controls, failed-response retry UUID reuse, sibling locking and layout.
- Actual Google OAuth, provider credentials/scopes, approved refunds, webhook delivery/cancellation,
  live infrastructure and production resource budgets remain NOT VERIFIED by these fixtures.

References: [Paddle cancellation](https://developer.paddle.com/api-reference/subscriptions/cancel-subscription/),
[refund adjustments](https://developer.paddle.com/build/transactions/create-transaction-adjustments/),
[SDK retry/idempotency guidance](https://developer.paddle.com/sdks/libraries/),
[transaction capture timestamps](https://developer.paddle.com/api-reference/transactions/get-transaction/).
