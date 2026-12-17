import "server-only";
import { Types, type ClientSession } from "mongoose";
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
 * Nothing sells Pro yet and nothing here charges anyone: no prices, no payment details. A
 * payment provider (step 3) reports into `recordSubscription` with `source: "provider"`.
 */

/** Lowercase provider names, e.g. a future "paddle" or "qpay". */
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
  | { source: "provider"; provider: string; externalId: string }
);

/** The person's plan after a change, and the row that changed. */
export type SubscriptionResult = Entitlements & { subscriptionId: Types.ObjectId };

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

type UserRow = { billing?: BillingSnapshot };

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
  return User.findById(userId).select({ billing: 1 }).session(session).lean<UserRow>();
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
    await adoptLegacy(input.userId, user, now, s);

    const fields = {
      plan: input.plan,
      status: input.status,
      startsAt: input.startsAt,
      endsAt: input.endsAt,
    };
    let subscriptionId: Types.ObjectId;
    if (input.source === "provider") {
      const key = { provider: input.provider, externalId: input.externalId };
      const existing = await Subscription.findOne(key)
        .select({ userId: 1 })
        .session(s)
        .lean<{ _id: Types.ObjectId; userId: Types.ObjectId }>();
      if (existing && !existing.userId.equals(input.userId)) {
        throw new TypeError("This provider subscription belongs to another account");
      }
      const row = await Subscription.findOneAndUpdate(
        key,
        { $set: fields, $setOnInsert: { userId: input.userId, source: "provider" } },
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
    return { ...(await syncInSession(input.userId, user, now, s)), subscriptionId };
  });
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
    return { ...(await syncInSession(row.userId, user, now, s)), subscriptionId };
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
