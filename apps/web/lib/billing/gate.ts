import "server-only";
import { trusted, type ClientSession, type Types } from "mongoose";
import { User } from "@/models/User";
import { entitlementClock } from "./clock";
import { entitlementsFor, type BillingSnapshot, type Entitlements } from "./entitlements";
import { isPaidPlan, PAID_PLANS, PLAN_IDS, type PlanId } from "./plans";

/**
 * The owner gate: how plan-dependent additions and plan changes are kept from racing.
 *
 * Every addition whose limit depends on the owner's plan (a room they host, …) runs in a
 * MongoDB transaction that first *writes* the owner's user document (`entitlementGate`),
 * then reads the plan from that same document. Every plan change (setBillingSnapshot)
 * writes that document too. Two transactions writing one document can't both commit: the
 * second gets a write conflict, and the transaction helper re-runs its callback on a fresh
 * snapshot, which then sees the other's result. So an addition either commits before a
 * downgrade (and stays: downgrades never remove anything) or re-reads the downgraded plan.
 * Canvas slots get the same guarantee from one conditional update on that same document
 * (`proAt`, lib/projects/service.ts).
 *
 * Decision time (the approved policy for Pro running out by time, which has no write):
 * an addition is allowed by Pro when Pro is valid at its *decision moment*, the clock reading
 * (`entitlementClock`) taken inside the transaction attempt, right after the gate write for
 * gated additions, or just before the conditional update for canvas slots. If that attempt
 * later commits after `proUntil`, the addition still stands; like everything added on Pro,
 * it is kept after Pro ends and only further additions are limited. No bound on the time
 * between the decision and the commit is assumed or promised. A decision at `proUntil`
 * exactly, or later, is Free. Every retried attempt takes a new decision moment.
 */

type GateRow = { billing?: BillingSnapshot };

export type GateDecision = Entitlements & {
  /** The decision moment: when the plan was evaluated (after the gate write). */
  decidedAt: Date;
};

/**
 * Takes the owner's gate inside `session` and returns their entitlements at the decision
 * moment, or null when the user doesn't exist. Must be called inside a transaction, before
 * the counts it guards (count with `decidedAt`).
 */
export async function gateOwner(
  ownerId: Types.ObjectId,
  session: ClientSession,
): Promise<GateDecision | null> {
  if (!session.inTransaction()) throw new Error("gateOwner must run inside a transaction");
  const row = await User.findOneAndUpdate(
    { _id: ownerId },
    { $inc: { entitlementGate: 1 } },
    { session, projection: { billing: 1 }, returnDocument: "after", timestamps: false },
  ).lean<GateRow>();
  if (!row) return null;
  const decidedAt = entitlementClock.now();
  return { ...entitlementsFor(row.billing, decidedAt), decidedAt };
}

/**
 * Filter matching users who have Pro at `now`, for single-document conditional updates on
 * the user document (those are atomic with plan changes without a separate gate). Agrees
 * with `hasPro` (lib/billing/entitlements.ts): a paid plan and a BSON date strictly after
 * `now`; strings or numbers never match ($gt on a Date only compares with dates).
 */
export function proAt(now: Date) {
  return {
    "billing.plan": trusted({ $in: [...PAID_PLANS] }),
    "billing.proUntil": trusted({ $gt: now }),
  };
}

/** A plan snapshot that can be stored. */
export type BillingSnapshotInput = { plan: PlanId; proUntil: Date | null };

/**
 * Checks a snapshot at runtime (TypeScript alone doesn't protect callers that build it from
 * provider data). A paid plan needs a valid Date `proUntil`; Free has none. Throws a
 * TypeError naming the problem, never the values.
 */
export function assertBillingSnapshot(snapshot: unknown): asserts snapshot is BillingSnapshotInput {
  if (!snapshot || typeof snapshot !== "object") throw new TypeError("Billing snapshot required");
  const { plan, proUntil } = snapshot as { plan?: unknown; proUntil?: unknown };
  if (typeof plan !== "string" || !(PLAN_IDS as readonly string[]).includes(plan)) {
    throw new TypeError("Unknown billing plan");
  }
  const validDate = proUntil instanceof Date && Number.isFinite(proUntil.getTime());
  if (isPaidPlan(plan)) {
    if (!validDate) throw new TypeError("A paid plan needs a valid proUntil date");
  } else if (proUntil !== null) {
    throw new TypeError("The free plan has no proUntil");
  }
}

/**
 * Stores a person's plan (the only writer of `User.billing`). Also bumps the gate, so a
 * plan change conflicts with any plan-dependent addition in flight. Pass the caller's
 * session to make it part of a larger transaction. Subscription changes call this
 * (lib/billing/subscriptions.ts, which derives the snapshot from the person's rows); nothing
 * the browser sends ever reaches it. Rejects malformed snapshots before writing. Once a person
 * has subscription rows, change their plan there: a direct call here is replaced the next time
 * their rows are synced.
 */
export async function setBillingSnapshot(
  userId: Types.ObjectId,
  snapshot: BillingSnapshotInput,
  session?: ClientSession,
): Promise<boolean> {
  assertBillingSnapshot(snapshot);
  const res = await User.updateOne(
    { _id: userId },
    {
      $set: { "billing.plan": snapshot.plan, "billing.proUntil": snapshot.proUntil },
      $inc: { entitlementGate: 1 },
    },
    { session, timestamps: false, runValidators: true },
  );
  return res.matchedCount === 1;
}
