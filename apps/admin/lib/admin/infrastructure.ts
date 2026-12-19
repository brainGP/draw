import "server-only";
import { countLabel } from "./display";
import { object, observationFailure, providerRead, short } from "./provider-read";
import type { AdminView } from "./types";

export async function addInfrastructure(view: AdminView, env = process.env) {
  view.notices.push(
    "Manual observations, cached per server instance for up to 30 seconds. Provider control-plane status is not an end-to-end drawing test. Missing/error observations never mean healthy.",
  );
  const flyView = { ...view, rows: [], columns: [], metrics: [], notices: [] } as AdminView;
  const upstashView = { ...view, rows: [], columns: [], metrics: [], notices: [] } as AdminView;
  await Promise.all([fly(flyView, env), upstash(upstashView, env)]);
  view.columns = flyView.columns;
  view.rows = flyView.rows;
  view.metrics.push(...flyView.metrics, ...upstashView.metrics);
  view.notices.push(...flyView.notices, ...upstashView.notices);
}

async function fly(view: AdminView, env: NodeJS.ProcessEnv) {
  const app = env.ADMIN_FLY_APP;
  const token = env.ADMIN_FLY_READ_TOKEN;
  view.notices.push(
    "Fly.io cost, measured CPU/RSS and traffic latency are not provided by the Machines list API. Allocated memory below is configuration, not measured usage; check Fly billing/metrics for actual cost and consumption.",
  );
  if (!app || !token) {
    view.metrics.push({
      label: "Fly.io",
      value: "Not configured",
      hint: "Set ADMIN_FLY_APP and a dedicated app-scoped read-only token.",
    });
    return;
  }
  if (!/^[a-z\d][a-z\d-]{0,62}$/.test(app)) {
    view.metrics.push({
      label: "Fly.io",
      value: "Invalid configuration",
      hint: "No request was sent.",
    });
    return;
  }
  try {
    const url = new URL(`https://api.machines.dev/v1/apps/${app}/machines`);
    url.searchParams.set("limit", "25");
    const data = await providerRead(url, `Bearer ${token}`);
    if (!Array.isArray(data) || data.length > 25) throw new Error("Invalid machines response");
    view.columns = ["Fly machine", "Region", "State", "Allocated memory (MiB)", "Reported checks"];
    view.rows = data.map((value) => {
      const row = object(value);
      if (typeof row.id !== "string" || !/^[a-z\d]{1,64}$/i.test(row.id))
        throw new Error("Invalid machine");
      const checks = Array.isArray(row.checks) ? row.checks : [];
      return {
        id: row.id,
        label: row.id,
        values: [
          short(row.region),
          short(row.state),
          countLabel(object(object(row.config).guest).memory_mb),
          checks.length
            ? checks
                .slice(0, 10)
                .map((c) => short(object(c).status))
                .join(", ")
            : "Not reported",
        ],
      };
    });
    view.metrics.push({
      label: "Fly.io Machines API",
      value: "Responded",
      hint: "At most 25 machines; a stopped machine can be intentional idle shutdown.",
    });
  } catch (error) {
    view.columns = [];
    view.rows = [];
    view.metrics.push({ label: "Fly.io", value: "Unavailable", hint: observationFailure(error) });
  }
}

async function upstash(view: AdminView, env: NodeJS.ProcessEnv) {
  const id = env.ADMIN_UPSTASH_DATABASE_ID;
  const email = env.ADMIN_UPSTASH_EMAIL;
  const key = env.ADMIN_UPSTASH_API_KEY;
  if (!id || !email || !key) {
    view.metrics.push({
      label: "Upstash",
      value: "Not configured",
      hint: "Dedicated management API credentials are required; Redis REST tokens are not management credentials.",
    });
    return;
  }
  if (!/^[a-z\d-]{1,64}$/i.test(id) || /[:\r\n]/.test(email) || /[\r\n]/.test(key)) {
    view.metrics.push({
      label: "Upstash",
      value: "Invalid configuration",
      hint: "No request was sent.",
    });
    return;
  }
  try {
    const url = new URL(`https://api.upstash.com/v2/redis/stats/${id}`);
    url.searchParams.set("period", "1h");
    const raw = await providerRead(
      url,
      `Basic ${Buffer.from(`${email}:${key}`).toString("base64")}`,
    );
    const data = object(raw);
    if (
      !Object.keys(data).length ||
      !["total_monthly_requests", "current_storage", "total_monthly_billing"].some((k) =>
        Object.hasOwn(data, k),
      )
    )
      throw new Error("Invalid stats response");
    view.metrics.push({
      label: "Upstash stats API",
      value: "Responded",
      hint: "Provider usage observation; not a Redis command round-trip or realtime fan-out check.",
    });
    for (const [field, label, hint] of [
      [
        "total_monthly_requests",
        "Upstash monthly requests",
        "Provider's current-month request counter.",
      ],
      ["current_storage", "Upstash storage (bytes)", "Provider's current storage value."],
      [
        "total_monthly_bandwidth",
        "Upstash monthly bandwidth (bytes)",
        "Provider's current-month bandwidth counter.",
      ],
    ])
      view.metrics.push({ label, value: countLabel(data[field]), hint });
    const cost = data.total_monthly_billing;
    view.metrics.push({
      label: "Upstash monthly billing",
      value:
        typeof cost === "number" && Number.isFinite(cost) && cost >= 0
          ? String(cost)
          : "Not reported",
      hint: "Raw provider billing value; currency/unit is not inferred. Confirm the invoice and account billing settings.",
    });
  } catch (error) {
    view.metrics.push({ label: "Upstash", value: "Unavailable", hint: observationFailure(error) });
  }
}
