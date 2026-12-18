/** Pure catalog shared by the app and standalone Node administration scripts. */
export const FREE_LIMITS = Object.freeze({
  projects: 20,
  openRooms: 2,
  collaborators: 10,
  layers: 32,
});
// Pro layers stay 64 until the device benchmark and a separate owner approval.
export const PRO_LIMITS = Object.freeze({
  projects: 300,
  openRooms: 15,
  collaborators: 50,
  layers: 64,
});
export const PAID_PLANS = /** @type {const} */ (["pro_monthly", "pro_yearly", "pro_3m"]);
