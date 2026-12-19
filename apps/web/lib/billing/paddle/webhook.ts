import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { Types } from "mongoose";
import { connectDB } from "@/lib/db/connect";
import type { PaidPlan } from "@/lib/billing/plans";
import {
  recordSubscription,
  revokeProviderSubscription,
  type SubscriptionInput,
} from "@/lib/billing/subscriptions";
import type { SubscriptionStatus } from "@/models/Subscription";
import { User } from "@/models/User";
import { Subscription } from "@/models/Subscription";
import { finishPaddleCancellation, recoverCheckoutTransaction } from "./lifecycle";
import { SUBSCRIPTION_ID } from "./api";
import { checkoutAdmissionProblem } from "./admission";
import type { PaddleConfig } from "./config";

/**
 * Paddle webhooks (stage C3, step 3): checking that a notification really comes from Paddle,
 * and turning subscription and refund events into subscription rows
 * (lib/billing/subscriptions.ts), which keep `User.billing` in step.
 *
 * Paddle delivers at least once and in no set order. Every change here is safe to repeat,
 * and each subscription event carries its `occurred_at`, so an older event never overwrites
 * a newer one (recordSubscription). Duplicates therefore need no event log.
 */
export const PADDLE_PROVIDER = "paddle";

/**
 * How far a signature's timestamp may be from now. Paddle's samples use 5 seconds; this is
 * wider so a cold start doesn't refuse a fresh delivery. A replayed event changes nothing
 * (see above), so the window only limits how long a captured request stays usable.
 */
export const SIGNATURE_TOLERANCE_SECONDS = 60;

/**
 * Checks a `Paddle-Signature` header (`ts=…;h1=…`): HMAC-SHA256 of `${ts}:${rawBody}` with the
 * destination's secret key, hex, compared in constant time. Any of several `h1` values may
 * match (Paddle sends more than one while a secret is rotated).
 */
export function verifyPaddleSignature(
  header: string | null,
  rawBody: string,
  secret: string,
  nowMs = Date.now(),
  toleranceSeconds = SIGNATURE_TOLERANCE_SECONDS,
): boolean {
  if (!header || header.length > 1_000) return false;
  let ts: string | null = null;
  const sigs: string[] = [];
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    const key = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (key === "ts") ts = value;
    else if (key === "h1") sigs.push(value);
  }
  if (!ts || !/^\d{1,12}$/.test(ts) || sigs.length === 0) return false;
  if (Math.abs(nowMs / 1000 - Number(ts)) > toleranceSeconds) return false;
  const expected = createHmac("sha256", secret).update(`${ts}:${rawBody}`).digest();
  return sigs.some((sig) => {
    if (!/^[a-f0-9]{64}$/i.test(sig)) return false;
    return timingSafeEqual(Buffer.from(sig, "hex"), expected);
  });
}

/** The part of a Paddle notification this app reads. */
export type PaddleEvent = {
  event_id?: unknown;
  event_type?: unknown;
  occurred_at?: unknown;
  data?: unknown;
};

const DAY_MS = 24 * 60 * 60 * 1000;
/**
 * A failed renewal (`past_due`) keeps Pro while Paddle retries the card, as Paddle advises,
 * but for at most this long after the payment was due. Paddle's own recovery cancels the
 * subscription after up to 30 days (its default), and that cancellation ends Pro sooner.
 */
export const PAST_DUE_GRACE_MS = 30 * DAY_MS;

function date(v: unknown): Date | null {
  if (typeof v !== "string") return null;
  const d = new Date(v);
  return Number.isFinite(d.getTime()) ? d : null;
}

type PaddleItem = {
  status?: unknown;
  price?: { product_id?: unknown; billing_cycle?: { interval?: unknown; frequency?: unknown } };
};
type PaddleSubscription = {
  id?: unknown;
  status?: unknown;
  custom_data?: { userId?: unknown } | null;
  started_at?: unknown;
  first_billed_at?: unknown;
  created_at?: unknown;
  paused_at?: unknown;
  canceled_at?: unknown;
  current_billing_period?: { starts_at?: unknown; ends_at?: unknown } | null;
  billing_cycle?: { interval?: unknown; frequency?: unknown } | null;
  scheduled_change?: { action?: unknown; effective_at?: unknown } | null;
  items?: unknown;
};

/** Monthly and yearly Pro; any other cycle isn't sold and isn't recorded. */
function planFor(
  cycle: { interval?: unknown; frequency?: unknown } | null | undefined,
): PaidPlan | null {
  if (!cycle || cycle.frequency !== 1) return null;
  if (cycle.interval === "month") return "pro_monthly";
  if (cycle.interval === "year") return "pro_yearly";
  return null;
}

/** Why a subscription event was left alone (logged, and answered 200 so Paddle stops). */
export type Skip = { skip: string };

/**
 * Maps a Paddle subscription to one subscription row, or says why it is skipped.
 *
 * - `active` / `trialing`: Pro until the current period ends. A scheduled cancel or pause
 *   means it won't renew (`canceled`), and Pro ends when that takes effect.
 * - `past_due`: a renewal payment failed and Paddle is retrying. Pro stays, for at most
 *   PAST_DUE_GRACE_MS after the payment was due, and never past the period it pays for.
 * - `paused` / `canceled`: Pro ends when the subscription was paused or canceled.
 *
 * A subscription that ended before it began (canceled at once) is recorded as revoked.
 */
export function mapPaddleSubscription(
  raw: unknown,
  eventAt: Date,
  config: Pick<PaddleConfig, "productId">,
): SubscriptionInput | Skip {
  if (!raw || typeof raw !== "object") return { skip: "no subscription" };
  const sub = raw as PaddleSubscription;
  if (typeof sub.id !== "string" || !SUBSCRIPTION_ID.test(sub.id)) return { skip: "bad id" };
  const userId = sub.custom_data?.userId;
  if (typeof userId !== "string" || !/^[a-f0-9]{24}$/i.test(userId)) {
    return { skip: "no account in custom_data" };
  }
  const items = Array.isArray(sub.items) ? (sub.items as PaddleItem[]) : [];
  const item = items.find((i) => i?.price?.product_id === config.productId);
  if (!item) return { skip: "not the Pro product" };
  const plan = planFor(item.price?.billing_cycle ?? sub.billing_cycle);
  if (!plan) return { skip: "unsupported billing cycle" };

  const startsAt = date(sub.started_at) ?? date(sub.first_billed_at) ?? date(sub.created_at);
  if (!startsAt) return { skip: "no start date" };
  const periodStart = date(sub.current_billing_period?.starts_at);
  const periodEnd = date(sub.current_billing_period?.ends_at);
  const change = sub.scheduled_change;
  const stopsAt =
    change && (change.action === "cancel" || change.action === "pause")
      ? date(change.effective_at)
      : null;

  let status: SubscriptionStatus;
  let endsAt: Date;
  switch (sub.status) {
    case "active":
    case "trialing":
    case "past_due": {
      if (!periodStart || !periodEnd) return { skip: "no billing period" };
      status = stopsAt ? "canceled" : "active";
      endsAt = periodEnd;
      if (sub.status === "past_due") {
        endsAt =
          periodEnd.getTime() > eventAt.getTime()
            ? // The period has moved on to the unpaid one: due at its start, never past its end.
              new Date(Math.min(periodEnd.getTime(), periodStart.getTime() + PAST_DUE_GRACE_MS))
            : // The period is still the last paid one: due when it ended.
              new Date(periodEnd.getTime() + PAST_DUE_GRACE_MS);
      }
      if (stopsAt && stopsAt.getTime() < endsAt.getTime()) endsAt = stopsAt;
      break;
    }
    case "paused":
      status = "canceled";
      endsAt = date(sub.paused_at) ?? eventAt;
      break;
    case "canceled":
      status = "canceled";
      endsAt = date(sub.canceled_at) ?? eventAt;
      break;
    default:
      return { skip: "unknown status" };
  }
  if (endsAt.getTime() <= startsAt.getTime()) {
    status = "revoked";
    endsAt = new Date(startsAt.getTime() + 1);
  }
  return {
    userId: new Types.ObjectId(userId),
    plan,
    status,
    source: "provider",
    provider: PADDLE_PROVIDER,
    externalId: sub.id,
    startsAt,
    endsAt,
    eventAt,
  };
}

/** The event can't be applied yet (its subscription isn't recorded); answer 503 so Paddle retries. */
export class RetryLater extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RetryLater";
  }
}

export type HandleResult = { outcome: "applied" | "ignored"; reason?: string };

/** Admission, subscription recording and consuming the reservation share one transaction. */
async function recordAdmittedSubscription(
  input: SubscriptionInput,
  raw: unknown,
  config: PaddleConfig,
) {
  if (input.source !== "provider") throw new Error("Provider subscription required");
  const m = await connectDB();
  return m.connection.transaction(async (session) => {
    const existing = await Subscription.findOne({
      provider: PADDLE_PROVIDER,
      externalId: input.externalId,
    })
      .select({ userId: 1 })
      .session(session)
      .lean();
    if (existing && !existing.userId.equals(input.userId))
      throw new RetryLater("subscription account binding differs");
    if (!existing) {
      const user = await User.findById(input.userId)
        .select({ billingCheckout: 1, billingDeletionRequested: 1 })
        .session(session)
        .lean();
      if (!user) return null; // Existing handler confirms cancellation for deleted accounts.
      // Deleting accounts are recorded revoked by recordSubscription, then canceled below.
      if (!user.billingDeletionRequested) {
        const problem = checkoutAdmissionProblem(raw, user.billingCheckout, input.plan, config);
        if (problem) throw new RetryLater(problem);
      }
    }
    // Existing, immutably bound rows keep their renewal/cancellation/legacy-price behavior.
    const result = await recordSubscription(input, session);
    const checkoutId = (raw as { custom_data?: { checkoutId?: unknown } } | null)?.custom_data
      ?.checkoutId;
    if (result && !existing && typeof checkoutId === "string") {
      await User.updateOne(
        { _id: input.userId, "billingCheckout.token": checkoutId },
        { $set: { billingCheckout: null } },
        { session },
      );
    }
    return result;
  });
}

const SUBSCRIPTION_EVENTS = new Set([
  "subscription.created",
  "subscription.activated",
  "subscription.updated",
  "subscription.past_due",
  "subscription.paused",
  "subscription.resumed",
  "subscription.canceled",
  "subscription.trialing",
  "subscription.imported",
]);
const ADJUSTMENT_EVENTS = new Set(["adjustment.created", "adjustment.updated"]);

/**
 * Applies one verified event. Subscription events record the subscription as it now stands.
 * An approved full refund, or an approved chargeback, revokes the subscription it was for:
 * Pro ends at once, and later events can't give it back (a new purchase is a new
 * subscription). Partial refunds, credits and everything else change nothing.
 */
export async function handlePaddleEvent(
  event: PaddleEvent,
  config: PaddleConfig,
): Promise<HandleResult> {
  const type = typeof event.event_type === "string" ? event.event_type : "";
  const eventAt = date(event.occurred_at);
  if (!eventAt) return { outcome: "ignored", reason: "no occurred_at" };

  if (type === "transaction.created" || type === "transaction.updated") {
    await recoverCheckoutTransaction(event.data);
    return { outcome: "applied" };
  }
  if (SUBSCRIPTION_EVENTS.has(type)) {
    const input = mapPaddleSubscription(event.data, eventAt, config);
    if ("skip" in input) return { outcome: "ignored", reason: input.skip };
    const result = await recordAdmittedSubscription(input, event.data, config);
    if (!result) {
      // A late legacy checkout must not keep charging a now-deleted account.
      await finishPaddleCancellation(config, input.source === "provider" ? input.externalId : "");
      return { outcome: "ignored", reason: "account not found; provider canceled" };
    }
    const data = event.data as { status?: unknown; custom_data?: { checkoutId?: unknown } };
    if (data.status === "canceled") {
      await Subscription.updateOne(
        {
          provider: PADDLE_PROVIDER,
          externalId: input.source === "provider" ? input.externalId : "",
        },
        { $set: { providerCanceledAt: new Date(), providerCancellationPending: false } },
      );
    }
    if (
      await Subscription.exists({
        provider: PADDLE_PROVIDER,
        externalId: input.source === "provider" ? input.externalId : "",
        providerCancellationPending: true,
      })
    ) {
      await finishPaddleCancellation(config, input.source === "provider" ? input.externalId : "");
    }
    return result.applied
      ? { outcome: "applied" }
      : { outcome: "ignored", reason: "older than the last event, or revoked" };
  }

  if (ADJUSTMENT_EVENTS.has(type)) {
    const adj = (event.data ?? {}) as {
      action?: unknown;
      type?: unknown;
      status?: unknown;
      subscription_id?: unknown;
    };
    const takesBack =
      adj.status === "approved" &&
      ((adj.action === "refund" && adj.type === "full") || adj.action === "chargeback");
    if (!takesBack) return { outcome: "ignored", reason: "adjustment keeps Pro" };
    const subId = adj.subscription_id;
    if (typeof subId !== "string" || !SUBSCRIPTION_ID.test(subId)) {
      return { outcome: "ignored", reason: "adjustment has no subscription" };
    }
    const result = await revokeProviderSubscription(PADDLE_PROVIDER, subId);
    // The refund came before its subscription was recorded: Paddle retries, and by then it is.
    if (!result && !(await Subscription.exists({ provider: PADDLE_PROVIDER, externalId: subId }))) {
      throw new RetryLater("refunded subscription not recorded yet");
    }
    await finishPaddleCancellation(config, subId);
    return { outcome: "applied" };
  }

  return { outcome: "ignored", reason: "event type not used" };
}
