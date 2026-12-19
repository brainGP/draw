import "server-only";
import { AdminPaymentOperation } from "@admin/models/AdminPaymentOperation";
import { ApiError } from "@/lib/api/errors";
import { readBodyLimited } from "@/lib/api/body";
import { REFUND_DAYS } from "@/lib/billing/plans";
import { object } from "./provider-read";

export function paymentConfig(env: Readonly<Record<string, string | undefined>> = process.env): {
  environment: "sandbox" | "production";
  key: string;
  base: string;
} {
  const environment = env.ADMIN_PADDLE_ENVIRONMENT;
  const key = env.ADMIN_PADDLE_WRITE_API_KEY;
  if (
    env.ADMIN_PADDLE_WRITES_ENABLED !== "true" ||
    !key ||
    (environment !== "sandbox" && environment !== "production") ||
    !(environment === "sandbox" ? /^pdl_sdbx_apikey_\S+$/ : /^pdl_live_apikey_\S+$/).test(key)
  )
    throw new ApiError(
      503,
      "PAYMENTS_DISABLED",
      "Financial actions require separately configured admin write credentials and explicit enablement.",
    );
  return {
    environment,
    key,
    base: environment === "sandbox" ? "https://sandbox-api.paddle.com" : "https://api.paddle.com",
  };
}
async function requestData(config: ReturnType<typeof paymentConfig>, path: string, body?: object) {
  const response = await fetch(`${config.base}${path}`, {
    method: body ? "POST" : "GET",
    redirect: "error",
    cache: "no-store",
    headers: {
      Authorization: `Bearer ${config.key}`,
      "Content-Type": "application/json",
      "Paddle-Version": "1",
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error("Provider response not confirmed");
  }
  const bytes = await readBodyLimited(
    new Request("https://admin.invalid/response", {
      method: "POST",
      body: response.body,
      duplex: "half",
    } as RequestInit),
    512 * 1024,
  );
  return object(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes))).data;
}

async function request(config: ReturnType<typeof paymentConfig>, path: string, body?: object) {
  return object(await requestData(config, path, body));
}

/** Called only AFTER an authenticated, audited intent commits. A crash/send timeout freezes the slot. */
export async function sendPaymentIntent(operationId: string): Promise<string> {
  const config = paymentConfig();
  const row = await AdminPaymentOperation.findOneAndUpdate(
    { operationId, state: "ready", environment: config.environment },
    { $set: { state: "sending", updatedAt: new Date() } },
    { returnDocument: "after" },
  ).lean();
  if (!row) {
    const existing = await AdminPaymentOperation.findOne({ operationId }).select("state").lean();
    return existing?.state ?? "uncertain";
  }
  // Becomes true just before the only POST. Before it, a failure provably sent nothing.
  let sent = false;
  try {
    // Verify provider ownership against the locally bound subscription, never arbitrary customer IDs.
    const sub = await request(config, `/subscriptions/${row.subscriptionId}`);
    if (
      sub.id !== row.subscriptionId ||
      typeof sub.customer_id !== "string" ||
      !/^ctm_[a-z\d]{26}$/.test(sub.customer_id)
    )
      throw new Error("Invalid subscription response");
    let data: Record<string, unknown>;
    if (row.action === "paddle.cancel") {
      const change = object(sub.scheduled_change);
      if (sub.status === "canceled" || change.action === "cancel") data = sub;
      else {
        sent = true;
        data = await request(config, `/subscriptions/${row.subscriptionId}/cancel`, {
          effective_from: "next_billing_period",
        });
      }
      if (
        data.id !== row.subscriptionId ||
        (data.status !== "canceled" && object(data.scheduled_change).action !== "cancel")
      )
        throw new Error("Cancellation not confirmed");
    } else {
      const txn = await request(config, `/transactions/${row.transactionId}`);
      // Invoice creation is not payment capture. Ambiguous/multi-capture histories require review.
      const captures = Array.isArray(txn.payments)
        ? txn.payments.map(object).filter((payment) => payment.status === "captured")
        : [];
      const capturedAt = captures.length === 1 ? captures[0].captured_at : null;
      const paidAt = typeof capturedAt === "string" ? Date.parse(capturedAt) : NaN;
      const age = Date.now() - paidAt;
      if (
        txn.id !== row.transactionId ||
        txn.subscription_id !== row.subscriptionId ||
        txn.customer_id !== sub.customer_id ||
        txn.status !== "completed" ||
        !Number.isFinite(age) ||
        age < 0 ||
        age > REFUND_DAYS * 86400000 ||
        object(object(txn.details).totals).total !== row.amount ||
        txn.currency_code !== row.currency
      )
        throw new Error("Refund eligibility or amount not confirmed");
      const adjustments = await requestData(
        config,
        `/adjustments?transaction_id=${row.transactionId}&per_page=1`,
      );
      if (!Array.isArray(adjustments) || adjustments.length !== 0)
        throw new Error("Existing or unassessable adjustment requires reconciliation");
      // A full refund is never automatically retried, even if the POST response is lost.
      sent = true;
      data = await request(config, "/adjustments", {
        action: "refund",
        type: "full",
        transaction_id: row.transactionId,
        reason: row.reason,
      });
      if (
        typeof data.id !== "string" ||
        !/^adj_[a-z\d]{26}$/.test(data.id) ||
        data.transaction_id !== row.transactionId ||
        data.action !== "refund" ||
        !["pending_approval", "approved", "rejected"].includes(String(data.status))
      )
        throw new Error("Refund response not confirmed");
    }
    const state = row.action === "paddle.cancel" ? "confirmed" : "submitted";
    await AdminPaymentOperation.updateOne(
      { _id: row._id, state: "sending" },
      { $set: { state, providerId: String(data.id), updatedAt: new Date() } },
    );
    return state;
  } catch {
    // held: checks failed before any POST, so Paddle received nothing. uncertain: a POST may
    // have reached Paddle. Both keep the slot frozen; only the operator's next step differs.
    const state = sent ? "uncertain" : "held";
    await AdminPaymentOperation.updateOne(
      { _id: row._id, state: "sending" },
      { $set: { state, updatedAt: new Date() } },
    );
    return state;
  }
}
