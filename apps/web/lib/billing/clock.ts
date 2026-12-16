/**
 * The clock every entitlement decision reads (lib/billing/gate.ts, canvas slots, quota).
 * One object so tests can pin the decision moment with `vi.spyOn(entitlementClock, "now")`
 * and count how many decisions (transaction attempts) were made. Production never replaces it.
 */
export const entitlementClock = {
  now: (): Date => new Date(),
};
