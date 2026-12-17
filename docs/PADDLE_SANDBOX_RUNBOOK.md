# Paddle sandbox acceptance runbook

Scope: only fresh local fixture databases and Paddle SANDBOX. Never use the owner's normal dev
server/database, production checkout or real cards. This is a manual acceptance procedure, not
a claim that the provider cases have already passed. Keep sanitized screenshots/provider IDs,
UTC timestamps and result notes; never capture keys, session cookies, portal tokens or card data.

## Prepare

1. Owner privately creates `apps/web/.env.local` with sandbox `PADDLE_ENVIRONMENT`, `PADDLE_API_KEY`,
   `PADDLE_CLIENT_TOKEN`, `PADDLE_WEBHOOK_SECRET`, `PADDLE_PRO_PRODUCT_ID`,
   `PADDLE_PRICE_PRO_MONTHLY`, `PADDLE_PRICE_PRO_YEARLY`. See
   [dashboard checklist](../PRODUCTION_CHECKLIST.md). Do not copy production credentials or ask
   someone to paste secrets into chat. The helper reads only this file, not `.env` or inherited keys.
2. From repository root:
   ```sh
   node apps/web/scripts/paddle-sandbox-check.mjs
   node apps/web/scripts/paddle-sandbox-check.mjs --read
   ```
   First command is offline. Second contacts only `sandbox-api.paddle.com`, reads at most one
   transaction/subscription each, and prints no returned customer records. It verifies read
   access only. Missing write scopes must fail actual sandbox actions, not be inferred from GET.
3. Start the manual isolated harness (installed local MongoDB test binary, redis-server and
   Playwright Chromium are prerequisites; this does not install anything):
   ```sh
   node --experimental-strip-types apps/web/scripts/paddle-sandbox-local.mjs --serve
   ```
   It starts a fresh named local replica-set DB, temporary Redis, dev server on **localhost:3212**
   and five separately seeded browser sessions: monthly, yearly, concurrent, deletion, pastdue.
   No real OAuth is needed. It does not touch the owner's port 3000 or read their database.
   Its development cache is `.next/paddle-sandbox`; Next may add that cache's generated type paths
   to tsconfig during startup. Review those generated changes; do not commit per-run cache paths.
4. Real provider-to-local webhooks need a public HTTPS endpoint. Have the owner explicitly
   approve/configure a sandbox-only tunnel or relay forwarding **only**
   `/api/billing/paddle/webhook` to port 3212. No tunnel is created automatically here. Do not
   forward the local control port 3213, settings, session endpoints or maintenance route.
   Configure this destination and its signing secret before starting the tests. Verify actual
   notification delivery in Paddle. Without this path, provider webhook E2E remains BLOCKED.
5. Confirm the checkout overlay says sandbox and uses only official
   [Paddle sandbox test cards](https://developer.paddle.com/sdks/sandbox/).
   Never use a real card. Public Paddle SDK/static resources are expected; live billing endpoints
   are blocked by the harness browser and its server-side configuration pins sandbox.

Use `http://127.0.0.1:3213/status` to inspect **only these fixture users**: account presence,
raw billing snapshot, pending intent and subscription cancellation markers. Compare dates to
current UTC and the effective Plan UI; a stored paid plan with an elapsed proUntil is Free.
Provider subscription IDs are evidence references, not authorization tokens. Do not log full
HTTP headers, checkout custom data/session tokens or portal URLs.

## Required cases

Use a fresh fixture account for each case. Do not count local fakes or a simulator as real payment evidence.

| Case | Steps | Required evidence |
| --- | --- | --- |
| Monthly | In monthly session choose $5/month, pay with sandbox card, wait for real subscription notification, reload Plan. | Exactly one completed provider transaction/subscription; monthly price; effective Pro and matching local provider ID/dates. |
| Yearly | In yearly session choose $48/year and complete the same flow. | Yearly price/period and one subscription, Pro in UI. |
| Concurrent checkout | In concurrent session, before buying, run the two local requests below. Open only the returned checkout, pay once, then try buying again. | During the race: responses are one success plus pending conflict, or both successes with the **same** transaction ID. Paddle shows one transaction for the fixture, then one subscription. Active-sub repeat returns 409. |
| Full refund inside 30 days | Refund the monthly fixture's full original transaction in **sandbox dashboard**. Wait for approved adjustment (not pending approval), then real notification. | Local row revoked, effective Pro lost, cancellation pending cleared, providerCanceledAt present, **Paddle subscription status canceled**, not merely scheduled_change. Verify no next renewal scheduled. |
| Delete active account | In deletion session buy Pro, wait for real notification, create a test canvas, then Profile > Delete account with confirmation. | Paddle confirms immediate canceled state **before** successful deletion; local account absent, retained billing row has cancellation proof. A provider failure/unsettled payment must leave deletion incomplete and preserve data at the pre-cleanup check. |
| past_due | In pastdue session create a subscription, use Paddle's supported sandbox failure/simulator workflow and inspect the real/fixture event period and occurred_at. | With actual dunning, record status/period and effective grace end: never beyond due +30 days or an earlier paid-period/cancellation boundary. Distinguish simulator mapping from actual failed renewal. A genuine elapsed 30-day retry window remains NOT VERIFIED unless observed or a documented provider clock/accelerated scenario establishes it. |

Run this **in the concurrent fixture's browser DevTools console**, at the local app origin (no tokens required):

```js
const buy = () => fetch('/api/billing/checkout', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ interval: 'month' })
}).then(async r => ({ status: r.status, body: await r.json() }));
console.table(await Promise.all([buy(), buy()]));
```

The returned transaction ID is not a secret. Do not print request headers or cookies. Do not
repeat the test by clearing a durable intent directly in MongoDB: that could create a second
payable checkout. Changing monthly/yearly first cancels the old unpaid checkout, returns 409,
and a later click creates the new one; verify the old transaction cannot be paid.

Sandbox refund approval and webhook retry behavior differ from live. Wait for approved state
in the dashboard, and inspect the actual delivery attempts; do not replace them with a fixed
sleep. See [Paddle sandbox differences](https://developer.paddle.com/sdks/sandbox/).

## Failure/retry evidence

- A missing/invalid webhook signature must be refused; use the local regression suite for
  deterministic rejection. Real notifications must reach the route with Paddle's own signature.
- To exercise cancellation failure safely, use local browser network routing/test-provider
  failure injection in the isolated harness only; do not revoke a shared key or change production
  network settings. A local fake proves application retry behavior, not a real provider outage.
- A failed approved-refund cancellation must retain the durable task and revoke access. The
  owner can retry **local fixture** maintenance without printing its secret:
  ```sh
  curl --fail --request POST http://127.0.0.1:3213/maintenance
  ```
  Verify provider state and cleared task afterwards. This endpoint exists only in the manual
  loopback harness; the application cron route still requires its secret. Never publish port 3213.
- After delivery retries are exhausted, an operator must replay/reconcile the failed event.
  In particular, a refund arriving before its subscription can still require replay: the app
  responds 503 while that row is missing. The cancellation outbox does not replace a durable
  inbox/provider-wide reconciliation of every missing event. Keep this as an explicit release risk.
- Check duplicate notification replay changes no access/history and creates no new purchase.
  Use Paddle's dashboard delivery retry; local signed fixture delivery is a separate test tier.
- Past-due boundary calculations have deterministic local coverage in `paddle-billing.test.ts`;
  they cannot replace actual sandbox dunning evidence. No production clock change is allowed.

## Finish and record

1. In sandbox dashboard cancel any remaining fixture subscriptions and capture sanitized state.
2. Save case results with real/simulated/local-fake labels and notification delivery outcomes.
3. Stop the helper with Ctrl-C. It stops only its own browser/server/Redis/replica set; the
   dedicated fixture DB is temporary. Preserve evidence before stopping. No developer/user DB is deleted.
4. Review generated ignored caches and Git-visible changes. Do not discard unrelated user work.
5. Run `env -u REALTIME_TICKET_SECRET npm run check`; run the two browser regressions against a
   fresh isolated app. The production suite still needs the owner-supplied legal identity and
   standard build. Do not skip the build's identity guard to claim production readiness.
