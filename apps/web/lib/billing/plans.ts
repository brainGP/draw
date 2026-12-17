/**
 * The plan catalog: what each plan allows. Pure data, no I/O, safe to import anywhere
 * (models, services, the browser).
 *
 * Free values are the limits everyone has today and must not change without approval.
 * Pro values are the approved proposal. Which plan applies to a person is decided on the
 * server only (lib/billing/entitlements.ts), never from anything the browser sends.
 */

export type PlanLimits = {
  /** Canvases a person owns (not counting "Recently deleted"). */
  readonly projects: number;
  /** Rooms a person hosts at once (waiting, live or paused). */
  readonly openRooms: number;
  /** People a canvas is shared with. */
  readonly collaborators: number;
  /** Layers in one canvas (enforced on the server from stage C2). */
  readonly layers: number;
};

export const FREE_LIMITS: PlanLimits = Object.freeze({
  projects: 100,
  openRooms: 5,
  collaborators: 50,
  layers: 64,
});

export const PRO_LIMITS: PlanLimits = Object.freeze({
  projects: 300,
  openRooms: 15,
  collaborators: 100,
  // Stays 64 until the low-end device benchmark passes and the change is approved.
  layers: 64,
});

/**
 * Paid plans. A person has Pro only on one of these, and only until `proUntil`. Pro sells
 * monthly and yearly (stage C3, step 3); `pro_3m` stays valid for anything already stored.
 */
export const PAID_PLANS = ["pro_monthly", "pro_yearly", "pro_3m"] as const;
export type PaidPlan = (typeof PAID_PLANS)[number];
export type PlanId = "free" | PaidPlan;
export const PLAN_IDS: readonly PlanId[] = ["free", ...PAID_PLANS];

export function isPaidPlan(plan: unknown): plan is PaidPlan {
  return typeof plan === "string" && (PAID_PLANS as readonly string[]).includes(plan);
}

/**
 * What Pro costs, for display only (stage C3, step 3). The amounts charged are the prices set
 * in Paddle (lib/billing/paddle/config.ts); keep these in step with them. US dollars.
 */
export const PRO_PRICES = Object.freeze({
  month: { plan: "pro_monthly", label: "$5", per: "month" },
  year: { plan: "pro_yearly", label: "$48", per: "year" },
} as const);
export type BillingInterval = keyof typeof PRO_PRICES;

/** Full refunds are given within this many days of a payment, and not after. */
export const REFUND_DAYS = 7;
