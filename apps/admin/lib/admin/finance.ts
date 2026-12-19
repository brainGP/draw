import "server-only";
import { object, observationFailure, providerRead, short } from "./provider-read";
import type { AdminView } from "./types";

/** Preserve provider minor-unit strings exactly; never add mixed currencies or float money. */
export function providerAmount(value: unknown, currency: unknown): string {
  if (
    typeof value !== "string" ||
    !/^\d{1,30}$/.test(value) ||
    typeof currency !== "string" ||
    !/^[A-Z]{3}$/.test(currency)
  )
    return "Not reported";
  try {
    if (!Intl.supportedValuesOf("currency").includes(currency)) return "Not reported";
    const decimals =
      new Intl.NumberFormat("en-US", { style: "currency", currency }).resolvedOptions()
        .maximumFractionDigits ?? 2;
    const divisor = BigInt(10) ** BigInt(decimals);
    const minor = BigInt(value);
    const major = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 }).format(
      minor / divisor,
    );
    return `${currency} ${major}${decimals ? `.${String(minor % divisor).padStart(decimals, "0")}` : ""} (${value} minor units)`;
  } catch {
    return "Not reported";
  }
}

export async function addFinance(view: AdminView, subscriptionId: string, env = process.env) {
  const environment = env.ADMIN_PADDLE_ENVIRONMENT;
  const key = env.ADMIN_PADDLE_READ_API_KEY;
  if (!key || !["sandbox", "production"].includes(environment ?? "")) {
    view.notices.push(
      "Not configured. Set the dedicated admin Paddle environment and read-only API key; public checkout credentials are not reused.",
    );
    return;
  }
  const sandbox = environment === "sandbox";
  if (
    !(sandbox ? /^pdl_sdbx_apikey_\S+$/ : /^pdl_live_apikey_\S+$/).test(key) ||
    !/^sub_[a-z\d]{26}$/.test(subscriptionId)
  ) {
    view.notices.push("Invalid monitoring configuration. No provider request was sent.");
    return;
  }
  view.metrics.push({
    label: "Provider environment",
    value: sandbox ? "Sandbox" : "Production",
    hint: "Read-only observation; does not change local entitlements.",
  });
  const refunds = view.section === "refunds";
  const url = new URL(
    refunds ? "/adjustments" : "/transactions",
    sandbox ? "https://sandbox-api.paddle.com" : "https://api.paddle.com",
  );
  url.searchParams.set("subscription_id", subscriptionId);
  url.searchParams.set("per_page", "25");
  view.notices.push(
    "Up to 25 most recent provider records for this local subscription. This is not total revenue or a complete accounting ledger. Displayed amounts retain provider minor units and currency.",
  );
  if (refunds)
    view.notices.push(
      "Refund adjustments include pending approval, approved/rejected refunds, credits and disputes. These are provider records, not unsubmitted support requests. Manage account on the Billing record opens separately confirmed financial commands; this observation page never submits a refund.",
    );
  try {
    const payload = object(await providerRead(url, `Bearer ${key}`));
    const data = payload.data;
    if (!Array.isArray(data) || data.length > 25) throw new Error("Invalid provider list");
    const records = data.map(object);
    // Reject a response outside the requested subscription scope, rather than exposing it.
    if (
      records.some(
        (row) =>
          row.subscription_id !== subscriptionId ||
          typeof row.id !== "string" ||
          !(refunds ? /^adj_[a-z\d]{26}$/ : /^txn_[a-z\d]{26}$/).test(row.id),
      )
    )
      throw new Error("Invalid provider scope");
    view.columns = [
      "Provider record",
      "Status",
      "Amount",
      "Created (provider)",
      refunds ? "Action / type" : "Origin",
    ];
    view.rows = records.map((row) => {
      const totals = refunds ? object(row.totals) : object(object(row.details).totals);
      return {
        id: String(row.id),
        label: String(row.id),
        values: [
          short(row.status),
          providerAmount(totals.total, row.currency_code),
          short(row.created_at),
          refunds ? `${short(row.action)} / ${short(row.type)}` : short(row.origin),
        ],
      };
    });
    if (object(object(payload.meta).pagination).has_more === true)
      view.notices.push(
        "More records exist. Use Paddle for the complete history; this page does not follow provider pagination URLs.",
      );
  } catch (error) {
    view.columns = [];
    view.rows = [];
    view.notices.push(observationFailure(error));
  }
}
