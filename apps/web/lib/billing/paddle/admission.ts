import type { PaidPlan } from "@/lib/billing/plans";
import type { PaddleConfig } from "./config";

/** A new grant needs the server's purchase intent, not merely a provider metadata user ID. */
export function checkoutAdmissionProblem(
  raw: unknown,
  reservation: unknown,
  plan: PaidPlan,
  config: Pick<PaddleConfig, "environment" | "productId" | "prices">,
): string | null {
  const sub = raw as { custom_data?: { checkoutId?: unknown }; items?: unknown } | null;
  const intent = reservation as {
    token?: unknown;
    interval?: unknown;
    environment?: unknown;
  } | null;
  if (
    !intent ||
    typeof intent.token !== "string" ||
    !intent.token ||
    intent.token.length > 128 ||
    sub?.custom_data?.checkoutId !== intent.token ||
    intent.environment !== config.environment
  )
    return "server checkout reservation not verified";
  const interval = intent.interval;
  if (
    (interval !== "month" && interval !== "year") ||
    plan !== (interval === "month" ? "pro_monthly" : "pro_yearly")
  )
    return "checkout plan differs";
  if (!Array.isArray(sub.items) || sub.items.length !== 1) return "checkout items differ";
  const item = sub.items[0] as {
    quantity?: unknown;
    price?: {
      id?: unknown;
      product_id?: unknown;
      billing_cycle?: { interval?: unknown; frequency?: unknown };
    };
  } | null;
  if (
    item?.quantity !== 1 ||
    item.price?.id !== config.prices[interval] ||
    item.price.product_id !== config.productId ||
    item.price.billing_cycle?.interval !== interval ||
    item.price.billing_cycle.frequency !== 1
  )
    return "checkout price or quantity differs";
  return null;
}
