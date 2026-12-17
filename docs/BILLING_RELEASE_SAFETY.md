# Billing release safety corrections

Date: 2026-12-17. These changes do not activate sales, configure services or deploy anything.

## Purchase and cancellation ordering

`paddle/lifecycle.ts` reserves a checkout on the owner's User document inside an owner-gated
MongoDB transaction. Every process shares that reservation. Provider requests run **after**
the transaction commits, never inside a transaction callback that MongoDB can retry.
Repeated requests reuse the same draft/ready transaction. Different environments, paid transactions awaiting subscription delivery and ambiguous create
results return a conflict;
they never start a second charge. A canceled checkout is cleared only after provider confirmation.
The next request may reserve again. There is no automatic reservation timeout.

The reservation token travels in server-created `custom_data.checkoutId`. Signed
`transaction.created` / `transaction.updated` events can recover a lost create response.
Subscribe to these events before enabling checkout. If delivery is unavailable, an unresolved
reservation intentionally blocks another purchase and account deletion. Operator recovery must
first reconcile Paddle's transactions; never blindly clear it or infer failure from a timeout.
Changing the price first cancels the old draft/ready transaction and confirms cancellation;
it returns a conflict asking the person to choose the new price again. Only that later request
can reserve a new checkout. If payment has started, the switch blocks until settlement instead
of leaving two payable transactions open.

Full refund/chargeback processing commits local revocation **and**
`Subscription.providerCancellationPending` together. It then requests immediate Paddle
cancellation and verifies `status: canceled`, not just a scheduled change. Failed attempts keep
the task pending and return non-2xx for webhook retry. The existing maintenance job also retries
one bounded batch before its deadline; failed tasks rotate by update time. Concurrent retry is
safe: a terminal provider state is accepted even if an earlier response was lost. Terminal
confirmation is retained in `providerCanceledAt`; duplicate deliveries do not grant Pro again.
This does not issue refunds automatically or compensate historical duplicate payments.

Account deletion first durably sets `User.billingDeletionRequested`, blocking new purchases.
It cancels known unpaid checkouts, waits on unsettled/ambiguous payments and confirms immediate
cancellation of every known Paddle subscription, including expired/revoked local rows, before
artwork cleanup begins. Provider failures preserve login and artwork at that boundary. The
existing final owner-gated deletion transaction rechecks intent/uncanceled rows so a late webhook
cannot silently authorize deletion past an unconfirmed subscription. Late subscription events
during deletion become revoked cancellation tasks, not fresh Pro grants; events for an already
missing account request immediate provider cancellation. If an unrelated legacy purchase arrives
mid-cleanup, final deletion may pause after already-authorized artwork cleanup; cancellation
is retried and login remains until completion. Production-wide reconciliation is still required
for historical or externally created transactions not represented in the app.

Management access uses subscription records, not current Pro entitlement, so local expiry or
refund revocation does not hide the portal. Financial records remain after account deletion;
retention/anonymization requires a separate reviewed policy. Schema additions are optional/defaulted
User and Subscription fields; existing records fail closed for cancellation proof. No migration,
new index creation or package installation is included.

## Refund and legal release gate

`REFUND_DAYS = 30` is shared by Refund, Terms and Plan. Existing local-law disclosures remain.
The owner must replace `LEGAL_ENTITY.name`, `.address` and `.governingLaw`; no identity was guessed.
`apps/web/scripts/check-legal.mjs` is the web package's **prebuild** release gate. It rejects empty,
bracketed and TODO/TBD/PLACEHOLDER values. Live Paddle configuration also fails closed. Tests
check rejection and a synthetic valid identity; they do not certify legal correctness. Run the
standard documented `npm run build`, not a direct framework command that skips package lifecycle
hooks. Production build is intentionally blocked until the owner supplies the real identity.
This also blocks building fresh production browser fixtures; development browser evidence is
reported separately and must not be presented as a production build result.

## Operations

The expiry reset script now uses one dry-run/apply eligibility rule: known status, BSON Date,
strictly unexpired at reporting/decision time **and** MongoDB server `$$NOW`. Expired, missing,
malformed and unknown records remain untouched. `$max` cannot shorten a newer activity expiry.
Host-cap reporting reads the same pure catalog as C1 (5 Free / 15 Pro, strict Date billing).
The existing TTL-index creation safety check still blocks old expired rows after a refresh;
those rows require separately approved handling, not revival. All script regression execution
uses dedicated test replica-set databases; no production apply is authorized here.

Fly builds now need the repository root as Docker context and use the root lock with workspace
`npm ci`. `.dockerignore` allowlists only the manifests, lock and realtime source; env files,
caches and unrelated app source do not enter that context. Use the explicit config/Dockerfile
paths in the realtime README. Docker image execution is not verified unless separately reported.
`node:26-slim` remains a floating base tag; digest pinning/update policy remains an ops decision.

## Production verification checklist — operator only, not executed here

- Verify merchant eligibility/payouts, approved checkout domain and owner legal identity; get
  specialist review for global consumer, tax and age-related requirements. Do not paste secrets.
- Verify sandbox monthly/yearly purchase, retries, two tabs, cancel, refund, chargeback and
  account deletion; confirm provider state and absence of subsequent invoices.
- Verify notification subscriptions include the transaction events above, signatures, failed
  delivery alerts and recovery. Confirm a scheduler actually calls maintenance with CRON_SECRET.
- Inventory pending cancellation tasks/ambiguous intents and reconcile historical duplicate or
  untracked purchases before opening live sales. Future-period `syncBilling` scheduling remains open.
- In Vercel and Fly dashboards verify the same Upstash **TCP/TLS** database, matching REDIS_PREFIX
  (`dt-prod:`), matching REALTIME_TICKET_SECRET, valid `wss` REALTIME_URL/CSP and allowed origin.
  Never use REST tokens in place of the TCP connection URL. Keep Preview isolated.
- Verify actual connection quotas/costs, Node/image versions, Vercel root, Atlas indexes/backups
  and regional latency. No production index creation is part of this patch.
- Measure Fly/Upstash/Vercel cold start, reconnect and production-equivalent load. Connection
  limits in fly.toml are configuration, not capacity proof. F6 production budgets remain unverified.

## Regression boundaries

Local tests cover concurrent reservation/reuse, lost response recovery, mismatched events,
refund-outbox persistence/retry, deletion fencing/preservation, unpaid/paid checkout states,
scheduled versus terminal cancellation, late subscriptions, portal access after expiry and
shared room limits/expiry eligibility. Browser regressions check both Plan columns fit at
320/375/1440px and the 30-day refund copy. Do not mix sandbox and production subscription data in one database. Provider HTTP is faked in local tests: real Paddle
sandbox/API behavior is still a launch gate. No test threshold or entitlement limit was weakened.

### Isolated development browser checks

The production legal gate must not be bypassed for browser testing. Development-only
`DRAWTOGETHER_DEV_DIST_DIR=.next/<name>` selects a dedicated ignored Next cache/lock so local
browser tests can run on a separate port without touching the owner's port 3000 server.
The value is ignored in production, and restricted to a named `.next` child directory in dev.
It is a process option, not a change to an environment file. The production browser suite still
requires a successful standard build after the legal identity is supplied.

Provider API references used for this implementation:
[immediate subscription cancellation](https://developer.paddle.com/build/subscriptions/cancel-subscriptions/)
and [unpaid transaction cancellation](https://developer.paddle.com/api-reference/transactions/update-transaction/).
