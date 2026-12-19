import "server-only";
import { ApiError } from "@/lib/api/errors";
import type { BillingInterval } from "@/lib/billing/plans";
import type { PaddleConfig } from "./config";

/**
 * The few Paddle API calls the app makes (stage C3, step 3), against the environment's base
 * URL with the server-side key. API version pinned to 1 (`Paddle-Version`). Failures become a
 * 502 that says Paddle didn't answer; Paddle's own error text is logged, never shown.
 */
const TIMEOUT_MS = 10_000;
export const SUBSCRIPTION_ID = /^sub_[a-z\d]{26}$/;
export const TRANSACTION_ID = /^txn_[a-z\d]{26}$/;
const CUSTOMER_ID = /^ctm_[a-z\d]{26}$/;

function paddleUnavailable(): ApiError {
  return new ApiError(502, "PAYMENT_PROVIDER", "Payments aren't answering right now. Try again.");
}

async function paddleFetch(
  config: PaddleConfig,
  path: string,
  init: { method?: "GET" | "POST" | "PATCH"; body?: unknown } = {},
): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(`${config.apiBase}${path}`, {
      method: init.method ?? "GET",
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        "Paddle-Version": "1",
        Accept: "application/json",
        ...(init.body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      redirect: "error",
      cache: "no-store",
    });
  } catch {
    throw paddleUnavailable();
  }
  let json: unknown = null;
  try {
    json = await res.json();
  } catch {
    // Handled below: a non-JSON answer is a failure either way.
  }
  if (!res.ok || json === null || typeof json !== "object") {
    const code = (json as { error?: { code?: unknown } } | null)?.error?.code;
    console.error(
      JSON.stringify({
        level: "error",
        msg: "paddle api call failed",
        path: path.replace(/[a-z]{3}_[a-z\d]{26}/g, ":id"),
        status: res.status,
        code: typeof code === "string" ? code : undefined,
      }),
    );
    throw paddleUnavailable();
  }
  return (json as { data?: unknown }).data;
}

/**
 * Creates the transaction a checkout opens (POST /transactions): one Pro price, and the
 * account it is for in `custom_data`. Paddle copies that custom data to the subscription the
 * checkout creates, which is how a subscription finds its account (webhook.ts). The person's
 * email isn't sent: Paddle's checkout asks for it.
 */
export async function createCheckoutTransaction(
  config: PaddleConfig,
  userId: string,
  interval: BillingInterval,
  checkoutId: string,
): Promise<string> {
  const data = (await paddleFetch(config, "/transactions", {
    method: "POST",
    body: {
      items: [{ price_id: config.prices[interval], quantity: 1 }],
      custom_data: { userId, checkoutId },
    },
  })) as { id?: unknown } | undefined;
  if (typeof data?.id !== "string" || !TRANSACTION_ID.test(data.id)) throw paddleUnavailable();
  return data.id;
}

/**
 * A link to Paddle's customer portal for one subscription, where the person can cancel, see
 * invoices and change their card. Made fresh each time (portal links expire and mustn't be
 * cached): GET /subscriptions/{id} for the customer, then POST
 * /customers/{id}/portal-sessions. Only an https link on paddle.com is returned.
 */
export async function createPortalLink(
  config: PaddleConfig,
  subscriptionId: string,
): Promise<string> {
  if (!SUBSCRIPTION_ID.test(subscriptionId)) throw paddleUnavailable();
  const sub = (await paddleFetch(config, `/subscriptions/${subscriptionId}`)) as
    { customer_id?: unknown } | undefined;
  const customerId = sub?.customer_id;
  if (typeof customerId !== "string" || !CUSTOMER_ID.test(customerId)) throw paddleUnavailable();
  const session = (await paddleFetch(config, `/customers/${customerId}/portal-sessions`, {
    method: "POST",
    body: { subscription_ids: [subscriptionId] },
  })) as { urls?: { general?: { overview?: unknown } } } | undefined;
  const link = session?.urls?.general?.overview;
  if (typeof link !== "string" || !isPaddleLink(link)) throw paddleUnavailable();
  return link;
}

/** An https address on paddle.com or one of its subdomains. */
export function isPaddleLink(link: string): boolean {
  try {
    const u = new URL(link);
    return (
      u.protocol === "https:" &&
      !u.username &&
      !u.password &&
      !u.port &&
      (u.hostname === "paddle.com" || u.hostname.endsWith(".paddle.com"))
    );
  } catch {
    return false;
  }
}

/** Read authoritative provider state. Never infer cancellation from local entitlement expiry. */
export async function getPaddleSubscription(config: PaddleConfig, id: string) {
  if (!SUBSCRIPTION_ID.test(id)) throw paddleUnavailable();
  const data = (await paddleFetch(config, `/subscriptions/${id}`)) as
    { id?: unknown; status?: unknown } | undefined;
  if (data?.id !== id || typeof data.status !== "string") throw paddleUnavailable();
  return { id, status: data.status };
}

/** Retry-safe even when the first POST succeeded but its response was lost. */
export async function cancelPaddleSubscription(config: PaddleConfig, id: string): Promise<void> {
  if ((await getPaddleSubscription(config, id)).status === "canceled") return;
  try {
    const data = (await paddleFetch(config, `/subscriptions/${id}/cancel`, {
      method: "POST",
      body: { effective_from: "immediately" },
    })) as { id?: unknown; status?: unknown } | undefined;
    if (data?.id !== id || data.status !== "canceled") throw paddleUnavailable();
  } catch (err) {
    // Another worker (or our lost response) may already have canceled it.
    if ((await getPaddleSubscription(config, id)).status !== "canceled") throw err;
  }
}

export async function getPaddleTransaction(config: PaddleConfig, id: string) {
  if (!TRANSACTION_ID.test(id)) throw paddleUnavailable();
  const data = (await paddleFetch(config, `/transactions/${id}`)) as
    { id?: unknown; status?: unknown; subscription_id?: unknown } | undefined;
  if (data?.id !== id || typeof data.status !== "string") throw paddleUnavailable();
  return {
    id,
    status: data.status,
    subscriptionId:
      typeof data.subscription_id === "string" && SUBSCRIPTION_ID.test(data.subscription_id)
        ? data.subscription_id
        : null,
  };
}

/** Cancel an unpaid checkout. Paid/in-flight transactions must settle before deletion. */
export async function cancelPaddleTransaction(config: PaddleConfig, id: string): Promise<void> {
  const data = (await paddleFetch(config, `/transactions/${id}`, {
    method: "PATCH",
    body: { status: "canceled" },
  })) as { id?: unknown; status?: unknown } | undefined;
  if (data?.id !== id || data.status !== "canceled") throw paddleUnavailable();
}
