import { z } from "zod";
import { ApiError } from "@/lib/api/errors";
import { billingLimiter } from "@/lib/api/rate-limit";
import { withRoute } from "@/lib/api/route";
import { checkoutForUser } from "@/lib/billing/paddle/lifecycle";
import { paddleConfigOrNull } from "@/lib/billing/paddle/config";

const NO_STORE = { "Cache-Control": "private, no-store" };

/**
 * POST /api/billing/checkout { interval: "month" | "year" } → { transactionId }
 *
 * Starts buying Pro (stage C3, step 3): creates a Paddle transaction for the chosen price with
 * this account in its custom data. The browser then opens /pay?_ptxn=…, where Paddle.js shows
 * the checkout. Nothing is charged here. 409 when a Paddle subscription already gives this
 * account Pro (buying again would pay twice); 503 when Paddle isn't set up.
 */
export const POST = withRoute(
  { auth: true, body: z.object({ interval: z.enum(["month", "year"]) }) },
  async ({ user, body }) => {
    billingLimiter.check(user!.id);
    const config = paddleConfigOrNull();
    if (!config) throw new ApiError(503, "SERVICE_UNAVAILABLE", "Pro isn't for sale yet.");
    const transactionId = await checkoutForUser(config, user!.id, body.interval);
    return Response.json({ transactionId }, { headers: NO_STORE });
  },
);
