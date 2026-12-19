# CanvasTogether handoff (2026-12-17)

For whoever continues this work, human or AI. Where this file and the code disagree, trust the code.
Older design docs in `docs/` describe some plans that were never built.

## Project

npm workspaces monorepo, Node 22.15 or later:

- `apps/web`: Next.js on Vercel, with MongoDB Atlas and Upstash Redis. It owns everything that is saved.
- `apps/realtime`: a WebSocket service on Fly.io for live previews. It has no database access.
- `packages/engine`: the drawing engine and the Yjs document format.

Read `apps/web/AGENTS.md` before changing Next.js code.

## Rules (set by the owner)

- The owner handles Git. Don't stage, commit, push, reset, stash or clean unless they ask for it.
- Never deploy. Don't change Vercel, Fly, Upstash or MongoDB settings, or any environment variable.
- Never connect to production data for tests, and never run a script with `--apply`.
- Never print, commit or document secrets. Real credentials stay in ignored `.env` files.
- Don't install packages or change lockfiles without approval.
- Don't remove or weaken tests, assertions or timing limits to get a pass.
- Keep authentication, authorization, room isolation and rate limits as strict as they are.
- Do not expand billing/provider scope without separate approval. The later approved sandbox billing implementation already exists; the historical C3 planning boundary below is not a claim that billing is absent.
- Pro stays at 64 layers until the low-end device benchmark passes and the owner approves a change.
- Port 3000 is the owner's dev server. Stop only processes you started.

## Done

Current plan/UI update: see [Plan features and capacity measurement](docs/PLAN_FEATURES.md).
Approved limits are now Free 20 canvases / 2 open rooms / 10 collaborators / 32 layers,
Pro 300 / 15 / 50 / 64. Existing content is preserved. Raster/video download gates cover
existing exporters; GIF, SVG/PDF and larger room capacity remain coming soon.

C2/F6 follow-up: ordinary compaction now preserves the smaller lossless encoding and
never grows stored bytes just to reduce rows. This is not history GC; uncertain/deleted
history remains protected. See [capacity evidence](docs/F6_CAPACITY_BENCHMARK.md) and the
[checkpoint/epoch implementation](docs/F6_CHECKPOINT_EPOCH_DESIGN.md). The owner approved
manual checkpoints, fresh undo, preserved read-only old generations and no automatic replay
of old offline queues. Checkpoints are default-off (`CANVAS_CHECKPOINT_ENABLED`). The separate
8 MB Pro capacity experiment is default-off (`CANVAS_PRO_CAPACITY_ENABLED`); do not enable it
unless measured acceptance gates pass. Free/default budgets and rewrite ceilings are unchanged.

### Current approved plan limits (working tree supersedes the historical C1 catalog)

| Limit         | Free | Pro | Enforced                       |
| ------------- | ---- | --- | ------------------------------ |
| Canvases      | 20   | 300 | yes                            |
| Open rooms    | 2    | 15  | yes                            |
| Layers        | 32   | 64  | yes; existing content retained |
| Collaborators | 10   | 50  | yes, owner gate                |

- Code: `apps/web/lib/billing/` (`plans`, `entitlements`, `gate`, `clock`, `layers`).
- C1 limits are complete. C3 checkout/webhooks now exist (see below); live sales remain blocked by the legal-identity release gate and provider readiness. Missing or malformed billing counts as Free.
- Pro is decided at one moment inside each transaction attempt, and every retry decides again. An
  addition that commits after Pro ends still stands. No commit-time limit is promised.
- Downgrades never delete or lock anything. They only block new additions.
- Restoring from Recently deleted needs a free canvas slot.
- Rooms past `expiresAt` count as gone and can't be revived through the room code.

### C2: canvas storage and layer limits (committed in `50605b9`)

- `apps/web/lib/sync/canvas-store.ts` is the only writer of canvas state. Lint rules, Mongoose hooks
  and command monitoring in tests enforce that.
- Every solo save and every room update is validated and counted exactly, so the earlier gap (a
  hand-made room update bringing back deleted layers) is closed.
- A canvas already over the limit keeps its layers and keeps saving. Only added layers are refused.
- Details: `docs/perf/C2A_STABILIZATION.md`.

### After C2 (new in the commit that adds this file)

- **Lifecycle:** safe permanent deletion with retries, stale saves can't bring back deleted canvases,
  all-or-nothing duplicates, and account deletion no longer revives expired rooms.
  Details: `docs/perf/C2_LIFECYCLE_INTEGRITY.md`.
- **F6 performance:** faster history merging, less memory held by compressed rows, and a fixed
  observer leak. Details: `docs/perf/F6_AUDIT.md` and `docs/perf/F6_IMPLEMENTATION.md`.

This work has had no independent review yet.

## Open follow-ups

1. **Review the lifecycle and F6 work** (read-only) before it reaches `main`.
2. **Room history cost (F6).** Every room update still reloads the canvas's whole history under the
   owner's gate (5,001 rows, four simultaneous updates: up to 937 ms). Now in `canvas-store.ts`:
   `ROOM_HISTORY_BUDGET` refuses an append past 10,000 rows, 2 MB stored or 3 MB merged with
   413 `CANVAS_HISTORY_TOO_LARGE` before history is fetched or merged, and appends past
   `COMPACT_AT` compact right after they commit (retrying every `COMPACT_RETRY_EVERY` rows).
   The `hostroom` probe in `load/f6-audit.load.ts` (8 players, M2) showed that cost follows the
   total drawing, not rows: append p99 61 ms at 0.07 MB stored, 1.0 s at 1.8 MB, 5.2 s at 3.3 MB.
   **The existing production budget must remain unchanged in this task**: a room
   canvas already over 2 MB stored stops taking strokes (its artwork stays readable). Compaction
   and archive packing check the separate `ROOM_REWRITE_CEILING` (24 MB stored, 32 MB merged), so
   such a canvas can still shrink and take strokes again once it fits. The real fix,
   a revisioned materialized snapshot/batching design, still needs its own measured correctness
   review. Drawing-shaped updates must never bypass exact resulting-state validation.
   **Early warning:** the server says how full a room canvas's history is (`historyUsed` in
   `canvas-store.ts`: the largest of rows, stored and merged bytes against the budget, rounded
   down to hundredths) in the `X-History-Used` header of `/sync` and as `historyUsed` in the
   `/updates` answer; solo canvases get neither. From `NEAR_FULL_AT` (0.8,
   `lib/drawing/canvas-sync.ts`) the studio shows a dismissable notice with the percentage
   (never above 99%) to everyone who can draw; at the budget the read-only "full" notice
   replaces it. The figure only changes when this browser syncs or stores a stroke, so someone
   who only watches others draw sees it go up on their next sync, not live.
3. **Room reset script corrected.** It refreshes only known statuses with a BSON date strictly in
   the future, including a server-time check during apply. Expired/missing/malformed/unknown rows
   stay unchanged; reporting and apply share the predicate. `$max` preserves newer activity.
   Host-cap reporting imports the shared plan catalog (Free 5, Pro 15). Never run production
   `--apply` without separate approval; skipped expired rows need separate explicit handling.
4. **Known limits of the lifecycle work:** old orphaned data isn't cleaned up, late thumbnail uploads
   can leave files behind, canvases with deleted content may never be compacted, and the "unsent
   changes" marker is shared between browser tabs.
5. **Small items:** the normal Recently deleted banner says "for 30 days" where "at least 30 days" is
   accurate, and `quota-meter.tsx` can report `aria-valuenow` above `aria-valuemax`.
6. **C3: all three steps written; step 3 (Paddle) waits on the owner's Paddle setup.**
   - Step 1: a read-only plan page at `/settings/plan` (`lib/billing/overview.ts`). It shows the
     plan, canvases and open rooms used against the limits, and Free next to Pro. Only enforced
     limits are shown, so sharing shows 50 for both until Pro's allowance is on.
   - Step 2: a provider-agnostic subscription record (`models/Subscription.ts`, collection
     `subscriptions`, written only by `lib/billing/subscriptions.ts`). Each row is one period of
     Pro: plan, status (`active`, `canceled` = won't renew but Pro stays until `endsAt`,
     `revoked` = no Pro), `startsAt`/`endsAt`, and source (`manual` grant, `legacy`, or
     `provider` with `provider` + `externalId`, unique together). `User.billing` (plan,
     proUntil) is unchanged and still what every limit reads; `recordSubscription`,
     `revokeSubscription` and `syncBilling` derive it from all the person's rows
     (`lib/billing/periods.ts`) and store it with `setBillingSnapshot` in the same transaction.
     Accounts with no rows keep their stored plan untouched; the first row recorded for someone
     whose stored plan still gives Pro also stores it as a `legacy` row.
   - Step 3: Pro sold through Paddle Billing (`lib/billing/paddle/`). Owner's decisions: $5 a
     month and $48 a year in US dollars, no free trial, a full refund if asked within 30 days of a
     payment and none after (the plan page says so, and that local law can give longer: EU, EEA,
     UK and Swiss buyers get 14 days on a first subscription payment whatever the policy says).
     - Buying: the plan page's buttons call `POST /api/billing/checkout`, which creates a Paddle
       transaction for the chosen price with the account id in `custom_data`, then loads
       `/pay?_ptxn=…`, where Paddle.js opens its overlay. `/pay` is the only page whose CSP allows
       Paddle (`next.config.ts`, `lib/security/headers.ts`); it is reached only by full page
       loads. Someone whose Paddle subscription already gives Pro can't buy again (409).
     - Webhook: `POST /api/billing/paddle/webhook` checks the `Paddle-Signature` HMAC (60 second
       tolerance), then maps `subscription.*` events to one row per Paddle subscription. Events
       can arrive late or twice: each row keeps the newest event time (`providerEventAt`) and
       older events change nothing. Scheduled cancellation = `canceled` until the period ends;
       paused or canceled = Pro ends then. `past_due` (a renewal failed): Pro stays for at most
       30 days after the payment was due, the same as Paddle's default retry window; if Paddle
       gives up it sends `canceled`. An approved full refund or chargeback revokes the row, and a
       revoked Paddle row never gives Pro again (a new purchase is a new subscription). A refund
       that arrives before its subscription answers 503 so Paddle retries.
     - Managing: Pro buyers get "Manage or cancel", which opens a fresh Paddle customer portal
       link (`POST /api/billing/portal`).
     - Owner setup, sandbox first (sandbox-vendors.paddle.com):
       1. Catalog > Products: a product "Pro"; two prices on it, $5.00 USD monthly and $48.00 USD
          yearly, no trial.
       2. Checkout > Checkout settings: default payment link `https://<your domain>/pay`
          (`http://localhost:3000/pay` works for sandbox).
       3. Developer tools > Notifications: sandbox destination ending
          `/api/billing/paddle/webhook`, API version 1. Check **every** event below:
          - [ ] `subscription.created`
          - [ ] `subscription.activated`
          - [ ] `subscription.updated`
          - [ ] `subscription.past_due`
          - [ ] `subscription.paused`
          - [ ] `subscription.resumed`
          - [ ] `subscription.canceled`
          - [ ] `subscription.trialing`
          - [ ] `subscription.imported`
          - [ ] `adjustment.created`
          - [ ] `adjustment.updated`
          - [ ] `transaction.created`
          - [ ] `transaction.updated`
                Use that destination's signing secret. Real local delivery needs an owner-approved
                HTTPS tunnel/relay for this route only; none is configured by these changes.
       4. Developer tools > Authentication: sandbox server API key checkboxes:
          - [ ] Transactions Write — `transaction.write` (includes `transaction.read`):
                `POST /transactions`, `GET /transactions/{id}`, `PATCH /transactions/{id}`.
          - [ ] Subscriptions Write — `subscription.write` (includes `subscription.read`):
                `GET /subscriptions/{id}`, `POST /subscriptions/{id}/cancel` (immediately).
          - [ ] Customer portal sessions Write — `customer_portal_session.write`:
                `POST /customers/{id}/portal-sessions`.
          - [ ] Separate sandbox browser token (`test_…`); never expose the API key.
                Webhook ingestion uses the HMAC signing secret; it needs no notification-management
                API scope. No customer/catalog/adjustment-write scope is called by the app. The optional
                sandbox probe's transaction/subscription list GETs use the same read permissions.
                Exact endpoint/scope table and dashboard checklist: `PRODUCTION_CHECKLIST.md`.
       5. Set, in `apps/web/.env.local` and in Vercel: `PADDLE_ENVIRONMENT` (`sandbox` or
          `production`), `PADDLE_API_KEY`, `PADDLE_CLIENT_TOKEN`, `PADDLE_WEBHOOK_SECRET` (the
          destination's secret key), `PADDLE_PRO_PRODUCT_ID` (`pro_…`),
          `PADDLE_PRICE_PRO_MONTHLY` and `PADDLE_PRICE_PRO_YEARLY` (`pri_…`). With any missing,
          the plan page sells nothing and the routes answer 503.
       6. Run `npm run db:indexes -- --apply` before the first purchase, so the unique provider
          index exists.
       7. Test cards: Paddle's sandbox docs. Approved full refunds/chargebacks revoke local Pro
          and durably queue immediate provider cancellation. Webhook retries and the existing
          maintenance job retry cancellation; terminal provider confirmation is stored separately.
          Verify the real maintenance scheduler and the sandbox flow before live activation.
       8. Also subscribe to `transaction.created` and `transaction.updated`: their signed
          `custom_data.checkoutId` recovers a checkout whose create response was lost.
     - Legal pages: `/terms`, `/refund` (refund policy) and `/privacy` cover Pro, Paddle as
       Merchant of Record and the services that process data; they are linked from every
       footer (`LEGAL_LINKS` in `lib/site/legal.ts`, also the sitemap) and from the plan page's
       buy section. They are drafts, not legal advice. Before going live, fill in
       `LEGAL_ENTITY` in `lib/site/legal.ts` (legal name as registered with Paddle, address,
       governing law; the placeholders show on the pages), set `CONTACT_EMAIL`, and add the
       email provider to `/privacy` before reminder emails are switched on. Paddle's seller
       policy guidance asks for a refund window of 14 to 90 days; `REFUND_DAYS` is 30. `npm run build` now stops in prebuild until the owner replaces every legal identity placeholder. Live Paddle configuration also refuses placeholders.
     - Before going live: Paddle's domain review wants pricing, Terms (with the business name),
       Refund Policy and Privacy pages reachable from the site's navigation; then live keys,
       live prices and the live webhook destination. The CSP's Paddle hosts come from Paddle's
       docs; check the browser console on `/pay` in sandbox.
   - Purchase intent is durable on User and serialized with the owner gate. Retries reuse one
     transaction; a create with an uncertain result never expires into another purchase. Such an
     intent may require signed transaction-event recovery or separately approved operator recovery.
   - Account deletion fences new purchases, cancels known unpaid checkouts/provider subscriptions,
     and verifies terminal cancellation before deleting artwork. Uncertain payment/provider failure
     preserves the account for retry. The final transaction rechecks concurrently arriving rows.
     Financial subscription records remain; their retention policy still needs legal review.
   - Maintenance schedule is now declared in `apps/web/vercel.json`: daily `0 19 * * *`
     (19:00 UTC / next-day 03:00 Ulaanbaatar). Existing Bearer CRON_SECRET guard and lease apply.
     Source configuration is verified locally; actual registration/invocation needs a separately
     approved deployment and owner log check. Daily fallback is not an immediate cancellation SLA.
   - Sandbox acceptance steps: `docs/PADDLE_SANDBOX_RUNBOOK.md`; guarded preflight and optional
     isolated manual harness live in `apps/web/scripts/paddle-sandbox-*.mjs`.
   - Still open: scheduled `syncBilling` across future-period gaps, provider-wide reconciliation of
     historical/untracked purchases, actual scheduler invocation, data retention and email provider.
     See `docs/BILLING_RELEASE_SAFETY.md` for the current patch, evidence and launch checklist.

## Admin actions (2026-12-19)

Audited admin commands (profile, sessions, room end, manual Pro grant/revoke, Paddle refund and
period-end cancel) are described in `docs/ADMIN_ACTIONS.md`. Financial writes are off unless
`ADMIN_PADDLE_WRITES_ENABLED=true`; keep them off until sandbox E2E passes. Storage is
provisioned by an operator with `npm run db:provision -w @drawtogether/admin` (dry run first).
DB-backed admin tests: `npm run test:integration -w @drawtogether/admin` (local MongoDB).

## Checks

Run from the repository root:

```sh
env -u REALTIME_TICKET_SECRET npm run check # types, lint, formatting, unit and API tests
npm run test:e2e -w web      # browser tests, about 15 minutes, needs a production build first
```

Tests start their own local MongoDB and Redis. Production builds read environment variables, so point
them at a local address; `docs/perf/C2_LIFECYCLE_INTEGRITY.md` has the exact guarded build command.

## Brand transition (2026-12-18)

CanvasTogether uses `https://canvastogether.com` as the canonical production origin. The owner
supplied Bat-Orgil's public Mongolia address; legal identity placeholders are now filled and the
existing build guard stays enabled. Contact email is still owner-configured, not guessed.
See PRODUCTION_CHECKLIST.md for the domain/provider rollout steps. No infrastructure rename,
DNS/provider setting change or deployment accompanies these source changes. Existing technical
`drawtogether` namespaces remain for data compatibility. Public brand assets use `canvastogether-*`;
old asset URLs remain aliases with updated artwork for existing consumers.
