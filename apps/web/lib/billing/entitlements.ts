import { FREE_LIMITS, isPaidPlan, PRO_LIMITS, type PlanLimits } from "./plans";

/**
 * What the server has stored about a person's plan (`User.billing`). Missing (every account
 * from before billing) means Free. Only the billing code writes it (lib/billing/gate.ts).
 * Typed loosely on purpose: a stored row can hold anything, and reading must fail closed.
 */
export type BillingSnapshot =
  | {
      plan?: unknown;
      /** Pro access ends at this moment. Only a valid Date counts; anything else means Free. */
      proUntil?: unknown;
    }
  | null
  | undefined;

export type Entitlements = {
  pro: boolean;
  /** When Pro ends (null when not Pro). */
  proUntil: Date | null;
  limits: PlanLimits;
};

/**
 * The end of Pro as a time, or null. Only a real, valid `Date` counts: strings, numbers and
 * invalid dates are refused, so this agrees with the database filter `proAt`
 * (lib/billing/gate.ts), which only matches BSON dates.
 */
function validUntil(v: unknown): number | null {
  if (!(v instanceof Date)) return null;
  const t = v.getTime();
  return Number.isFinite(t) ? t : null;
}

/**
 * Whether the stored snapshot gives Pro at `now`. Deterministic, and it fails closed: Pro
 * needs a paid plan *and* a valid Date `proUntil` strictly after `now`; at `proUntil` itself
 * Pro is over. Anything missing, unknown or malformed means Free.
 *
 * `now` is the decision moment (see "Decision time" in lib/billing/gate.ts): callers pass the
 * moment they decide at, so tests can pin it.
 */
export function hasPro(billing: BillingSnapshot, now: Date): boolean {
  if (!billing || !isPaidPlan(billing.plan)) return false;
  const until = validUntil(billing.proUntil);
  return until !== null && until > now.getTime();
}

/** The plan limits that apply at `now`. */
export function entitlementsFor(billing: BillingSnapshot, now: Date): Entitlements {
  const pro = hasPro(billing, now);
  return {
    pro,
    proUntil: pro ? new Date(validUntil(billing!.proUntil)!) : null,
    limits: pro ? PRO_LIMITS : FREE_LIMITS,
  };
}
