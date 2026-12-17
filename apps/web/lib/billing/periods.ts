import type { BillingSnapshotInput } from "./gate";
import { isPaidPlan, type PaidPlan } from "./plans";

/**
 * From subscription rows to the plan snapshot every limit reads (stage C3, step 2). Pure: no
 * I/O, so the rule can be tested on its own. lib/billing/subscriptions.ts stores the result.
 */

/** A stored subscription row as read back. Typed loosely: reading must fail closed. */
export type SubscriptionPeriod = {
  plan?: unknown;
  status?: unknown;
  startsAt?: unknown;
  endsAt?: unknown;
};

/** Statuses that give Pro inside their period. `revoked`, and anything unknown, give none. */
const GRANTING: readonly unknown[] = ["active", "canceled"];

function time(v: unknown): number | null {
  if (!(v instanceof Date)) return null;
  const t = v.getTime();
  return Number.isFinite(t) ? t : null;
}

/**
 * The snapshot the rows give at `now`. Pro needs a row that grants (active or canceled, a
 * paid plan, valid dates with `endsAt` after `startsAt`) whose period holds `now`:
 * `startsAt <= now < endsAt`, the same "Pro is over at its end" rule as `hasPro`.
 *
 * `proUntil` is the end of the unbroken run of periods from `now`: a period that starts at or
 * before the current end (overlapping or back to back, like a renewal) carries Pro on to its
 * own end. A period after a gap doesn't count yet, because the snapshot can't express a gap;
 * `syncBilling` must run again when it starts. The plan is the one of the period that ends
 * last in that run. No granting period at `now` means Free.
 */
export function deriveBillingSnapshot(
  rows: readonly SubscriptionPeriod[],
  now: Date,
): BillingSnapshotInput {
  const periods: { plan: PaidPlan; start: number; end: number }[] = [];
  for (const r of rows) {
    if (!GRANTING.includes(r.status) || !isPaidPlan(r.plan)) continue;
    const start = time(r.startsAt);
    const end = time(r.endsAt);
    if (start === null || end === null || end <= start) continue;
    periods.push({ plan: r.plan, start, end });
  }
  let until = now.getTime();
  let plan: PaidPlan | null = null;
  for (let grew = true; grew;) {
    grew = false;
    for (const p of periods) {
      if (p.start <= until && p.end > until) {
        until = p.end;
        plan = p.plan;
        grew = true;
      }
    }
  }
  return plan ? { plan, proUntil: new Date(until) } : { plan: "free", proUntil: null };
}
