import "server-only";
import { trusted, Types, type ClientSession } from "mongoose";
import { connectDB } from "@/lib/db/connect";
import { Subscription, type SubscriptionStatus } from "@/models/Subscription";
import { User } from "@/models/User";
import { entitlementClock } from "./clock";
import { entitlementsFor, hasPro, type BillingSnapshot, type Entitlements } from "./entitlements";
import { setBillingSnapshot } from "./gate";
import { deriveBillingSnapshot, type SubscriptionPeriod } from "./periods";
import { isPaidPlan, type PaidPlan } from "./plans";

/**
 * Subscriptions (stage C3, step 2): the provider-agnostic record of who has Pro, from when to
 * when, how it stands, and where it came from. The only writer of `subscriptions`.
 *
 * `User.billing` (plan, proUntil) stays what every limit reads (lib/billing/gate.ts). Each
 * change here derives it again from all of the person's rows (lib/billing/periods.ts) and
 * stores it with `setBillingSnapshot`, in the same transaction, so the rows and the snapshot
 * never disagree and the owner gate keeps plan changes from racing additions.
 *
 * Compatibility: a person with no rows keeps whatever `User.billing` already says (accounts
 * from before subscriptions, or Pro set directly). The first row recorded for someone whose
 * snapshot still gives Pro also stores that Pro as a `legacy` row, so it isn't lost.
 *
 * Nothing here charges anyone: no prices, no payment details. A payment provider (step 3:
 * Paddle, lib/billing/paddle/) reports into `recordSubscription` with `source: "provider"`.
 * Its reports can arrive out of order, so each carries the time it happened (`eventAt`) and
 * an older one never overwrites a newer one. A provider's row that was revoked (a refund or
 * a chargeback) stays revoked: later reports about the same subscription don't give it back.
 */

/** Lowercase provider names, e.g. "paddle". */
const PROVIDER_NAME = /^[a-z][a-z0-9_-]{0,31}$/;
const EXTERNAL_ID_MAX = 200;
const RECORDABLE_STATUSES: readonly SubscriptionStatus[] = ["active", "canceled", "revoked"];

/** A subscription period to record. `legacy` rows are only made here, never passed in. */
export type SubscriptionInput = {
  userId: Types.ObjectId;
  plan: PaidPlan;
  status: SubscriptionStatus;
  /** Pro starts here (inclusive)… */
  startsAt: Date;
  /** …and ends here (exclusive). Must be after `startsAt`. */
  endsAt: Date;
} & (
  | { source: "manual"; provider?: null; externalId?: null }
  | {
      source: "provider";
      provider: string;
      externalId: string;
      /** When the provider says this report happened; reports older than the row's last are ignored. */
      eventAt?: Date | null;
    }
);

/**
 * The person's plan after a change, and the row that changed. `applied` is false when a
 * provider's report was ignored (older than the last one applied, or the row is revoked).
 */
export type SubscriptionResult = Entitlements & {
  subscriptionId: Types.ObjectId;
  applied: boolean;
};

const validDate = (v: unknown): v is Date => v instanceof Date && Number.isFinite(v.getTime());

/**
 * Checks an input at runtime (a provider's data won't be checked by TypeScript). Throws a
 * TypeError naming the problem, never the values.
 */
export function assertSubscriptionInput(input: unknown): asserts input is SubscriptionInput {
  if (!input || typeof input !== "object") throw new TypeError("Subscription input required");
  const i = input as Record<string, unknown>;
  if (!(i.userId instanceof Types.ObjectId)) throw new TypeError("A user id is required");
  if (!isPaidPlan(i.plan)) throw new TypeError("Unknown paid plan");
  if (!(RECORDABLE_STATUSES as readonly unknown[]).includes(i.status)) {
    throw new TypeError("Unknown subscription status");
  }
  if (!validDate(i.startsAt) || !validDate(i.endsAt)) {
    throw new TypeError("A subscription needs valid start and end dates");
  }
  if (i.endsAt.getTime() <= i.startsAt.getTime()) {
    throw new TypeError("A subscription must end after it starts");
  }
  if (i.source === "provider") {
    if (typeof i.provider !== "string" || !PROVIDER_NAME.test(i.provider)) {
      throw new TypeError("A provider subscription needs a lowercase provider name");
    }
    if (
      typeof i.externalId !== "string" ||
      i.externalId.length === 0 ||
      i.externalId.length > EXTERNAL_ID_MAX
    ) {
      throw new TypeError("A provider subscription needs the provider's id");
    }
    if ((i.eventAt ?? null) !== null && !validDate(i.eventAt)) {
      throw new TypeError("A provider's event time must be a valid date");
    }
  } else if (i.source === "manual") {
    if ((i.provider ?? null) !== null || (i.externalId ?? null) !== null) {
      throw new TypeError("A manual subscription has no provider");
    }
  } else {
    throw new TypeError("Unknown subscription source");
  }
}

/** Runs `fn` in the caller's transaction, or in a new one. */
async function withSession<T>(
  session: ClientSession | undefined,
  fn: (s: ClientSession) => Promise<T>,
): Promise<T> {
  if (session) {
    if (!session.inTransaction()) throw new Error("Billing changes must run inside a transaction");
    return fn(session);
  }
  const m = await connectDB();
  let result: T;
  await m.connection.transaction(async (s) => {
    result = await fn(s);
  });
  return result!;
}

type UserRow = { billing?: BillingSnapshot; billingDeletionRequested?: boolean };

/**
 * Derives the person's snapshot from all their rows and stores it. With no rows, nothing is
 * written and their current snapshot is returned as it is (compatibility).
 */
async function syncInSession(
  userId: Types.ObjectId,
  user: UserRow,
  now: Date,
  session: ClientSession,
): Promise<Entitlements> {
  const rows = await Subscription.find({ userId })
    .select({ plan: 1, status: 1, startsAt: 1, endsAt: 1 })
    .session(session)
    .lean<SubscriptionPeriod[]>();
  if (rows.length === 0) return entitlementsFor(user.billing, now);
  const snapshot = deriveBillingSnapshot(rows, now);
  if (!(await setBillingSnapshot(userId, snapshot, session))) {
    throw new Error("The account disappeared during a billing change");
  }
  return entitlementsFor(snapshot, now);
}

/**
 * Stores Pro that is in `User.billing` but has no row yet, before the person's first row is
 * recorded, so recording a row never takes Pro away.
 */
async function adoptLegacy(
  userId: Types.ObjectId,
  user: UserRow,
  now: Date,
  session: ClientSession,
): Promise<void> {
  if (!hasPro(user.billing, now)) return;
  if (await Subscription.exists({ userId }).session(session)) return;
  await Subscription.create(
    [
      {
        userId,
        // hasPro checked both: a paid plan and a valid Date after now.
        plan: user.billing!.plan as PaidPlan,
        // Nothing renews it: it ends when the stored Pro ends.
        status: "canceled",
        source: "legacy",
        startsAt: now,
        endsAt: user.billing!.proUntil as Date,
      },
    ],
    { session },
  );
}

async function loadUser(userId: Types.ObjectId, session: ClientSession) {
  return User.findById(userId)
    .select({ billing: 1, billingDeletionRequested: 1 })
    .session(session)
    .lean<UserRow>();
}

/**
 * Records one period of Pro and updates the person's plan. A provider row is found again by
 * (provider, externalId), so reporting the same subscription twice updates it (renewal,
 * cancellation, revocation) rather than adding another; it can never move to another account.
 * A manual row is always new. Returns null, writing nothing, when the account doesn't exist.
 *
 * Decision time (lib/billing/gate.ts): the clock is read once per transaction attempt, and a
 * retried attempt reads it again. Pass `session` to join a larger transaction.
 */
export async function recordSubscription(
  input: SubscriptionInput,
  session?: ClientSession,
): Promise<SubscriptionResult | null> {
  assertSubscriptionInput(input);
  return withSession(session, async (s) => {
    const user = await loadUser(input.userId, s);
    if (!user) return null;
    const now = entitlementClock.now();

    let existing: ProviderRow | null = null;
    if (input.source === "provider") {
      existing = await Subscription.findOne({
        provider: input.provider,
        externalId: input.externalId,
      })
        .select({ userId: 1, status: 1, providerEventAt: 1 })
        .session(s)
        .lean<ProviderRow>();
      if (existing && !existing.userId.equals(input.userId)) {
        throw new TypeError("This provider subscription belongs to another account");
      }
      if (existing && ignoresReport(existing, input.eventAt ?? null)) {
        return {
          ...entitlementsFor(user.billing, now),
          subscriptionId: existing._id,
          applied: false,
        };
      }
    }
    await adoptLegacy(input.userId, user, now, s);

    const deleting = input.source === "provider" && user.billingDeletionRequested;
    const fields = {
      plan: input.plan,
      // A late checkout during deletion is a durable cancellation task, never a fresh grant.
      status: deleting ? "revoked" : input.status,
      ...(deleting ? { providerCancellationPending: true } : {}),
      startsAt: input.startsAt,
      endsAt: input.endsAt,
    };
    let subscriptionId: Types.ObjectId;
    if (input.source === "provider") {
      const key = { provider: input.provider, externalId: input.externalId };
      // An event time only moves forward: a report without one keeps the stored time.
      const eventAt = input.eventAt ?? null;
      const set = eventAt ? { ...fields, providerEventAt: eventAt } : fields;
      const row = await Subscription.findOneAndUpdate(
        key,
        { $set: set, $setOnInsert: { userId: input.userId, source: "provider" } },
        { upsert: true, session: s, returnDocument: "after", runValidators: true },
      )
        .select({ _id: 1 })
        .lean<{ _id: Types.ObjectId }>();
      subscriptionId = row!._id;
    } else {
      const [row] = await Subscription.create(
        [{ ...fields, userId: input.userId, source: "manual" }],
        { session: s },
      );
      subscriptionId = row._id;
    }
    return { ...(await syncInSession(input.userId, user, now, s)), subscriptionId, applied: true };
  });
}

type ProviderRow = {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  status: SubscriptionStatus;
  providerEventAt?: Date | null;
};

/**
 * Whether a provider's report about an existing row is ignored: the row is revoked (a refund
 * or chargeback is final), or the report happened before the last one applied. A report at
 * the same moment is applied again, which changes nothing when it is a repeat.
 */
function ignoresReport(row: ProviderRow, eventAt: Date | null): boolean {
  if (row.status === "revoked") return true;
  const last = row.providerEventAt;
  return Boolean(eventAt && last instanceof Date && last.getTime() > eventAt.getTime());
}

/**
 * Takes back the Pro one row gives (refund, chargeback, a manual grant withdrawn) and updates
 * the person's plan. Other rows still count. Returns null when the row doesn't exist.
 */
export async function revokeSubscription(
  subscriptionId: Types.ObjectId,
  session?: ClientSession,
): Promise<SubscriptionResult | null> {
  if (!(subscriptionId instanceof Types.ObjectId))
    throw new TypeError("A subscription id is required");
  return withSession(session, async (s) => {
    const row = await Subscription.findOneAndUpdate(
      { _id: subscriptionId },
      { $set: { status: "revoked" } },
      { session: s, returnDocument: "after" },
    )
      .select({ userId: 1 })
      .lean<{ userId: Types.ObjectId }>();
    if (!row) return null;
    const user = await loadUser(row.userId, s);
    if (!user) return null;
    const now = entitlementClock.now();
    return { ...(await syncInSession(row.userId, user, now, s)), subscriptionId, applied: true };
  });
}

/**
 * Revokes a provider's subscription found by the provider's own id (a refund or chargeback
 * reported by the provider). Returns null when no such row exists yet.
 */
export async function revokeProviderSubscription(
  provider: string,
  externalId: string,
  session?: ClientSession,
): Promise<SubscriptionResult | null> {
  if (!PROVIDER_NAME.test(provider)) throw new TypeError("A lowercase provider name is required");
  if (
    typeof externalId !== "string" ||
    externalId.length === 0 ||
    externalId.length > EXTERNAL_ID_MAX
  ) {
    throw new TypeError("The provider's id is required");
  }
  return withSession(session, async (s) => {
    const row = await Subscription.findOne({ provider, externalId })
      .select({ _id: 1 })
      .session(s)
      .lean<{ _id: Types.ObjectId }>();
    if (!row) return null;
    if (provider === "paddle") {
      await Subscription.updateOne(
        { _id: row._id, providerCanceledAt: trusted({ $not: { $type: "date" } }) },
        { $set: { providerCancellationPending: true } },
        { session: s },
      );
    }
    return revokeSubscription(row._id, s);
  });
}

/**
 * Derives the person's plan from their rows again, e.g. when a period recorded ahead of time
 * starts after a gap (nothing schedules this yet; step 3 decides when). Returns null when the
 * account doesn't exist. A person with no rows is left as they are.
 */
export async function syncBilling(
  userId: Types.ObjectId,
  session?: ClientSession,
): Promise<Entitlements | null> {
  if (!(userId instanceof Types.ObjectId)) throw new TypeError("A user id is required");
  return withSession(session, async (s) => {
    const user = await loadUser(userId, s);
    if (!user) return null;
    return syncInSession(userId, user, entitlementClock.now(), s);
  });
}
