import { ApiError } from "@/lib/api/errors";
import { billingLimiter } from "@/lib/api/rate-limit";
import { withRoute } from "@/lib/api/route";
import { paddleManagementSubscription } from "@/lib/billing/overview";
import { createPortalLink } from "@/lib/billing/paddle/api";
import { paddleConfigOrNull } from "@/lib/billing/paddle/config";

/**
 * POST /api/billing/portal → { url }: a fresh link to Paddle's customer portal for the Paddle
 * subscription that gives this account Pro, where the person cancels, changes their card or
 * gets invoices (stage C3, step 3). 404 when no Paddle subscription gives them Pro.
 */
export const POST = withRoute({ auth: true }, async ({ user }) => {
  billingLimiter.check(user!.id);
  const config = paddleConfigOrNull();
  if (!config) throw new ApiError(503, "SERVICE_UNAVAILABLE", "Billing isn't set up yet.");
  const current = await paddleManagementSubscription(user!.id);
  if (!current?.externalId) throw ApiError.notFound("There's no Pro subscription to manage.");
  const url = await createPortalLink(config, current.externalId);
  return Response.json({ url }, { headers: { "Cache-Control": "private, no-store" } });
});
