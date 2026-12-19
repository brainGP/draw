import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AdminView } from "../lib/admin/types";

const sub = `sub_${"a".repeat(26)}`;
const txn = `txn_${"b".repeat(26)}`;
const adj = `adj_${"c".repeat(26)}`;
const env = {
  NODE_ENV: "test",
  ADMIN_PADDLE_ENVIRONMENT: "sandbox",
  ADMIN_PADDLE_READ_API_KEY: "pdl_sdbx_apikey_fixture-only",
} as NodeJS.ProcessEnv;
const view = (section: AdminView["section"]): AdminView => ({
  section,
  actorId: "a".repeat(24),
  observedAt: new Date(0).toISOString(),
  columns: [],
  rows: [],
  metrics: [],
  notices: [],
  next: null,
});
beforeEach(() => vi.resetModules());
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("read-only provider boundaries", () => {
  it("makes no requests without explicit monitoring configuration", async () => {
    const fetch = vi.spyOn(globalThis, "fetch");
    const { addFinance } = await import("../lib/admin/finance");
    const { addInfrastructure } = await import("../lib/admin/infrastructure");
    const v = view("payments");
    await addFinance(v, sub, { NODE_ENV: "test" });
    await addInfrastructure(v, { NODE_ENV: "test" });
    expect(fetch).not.toHaveBeenCalled();
    expect(v.notices.join(" ")).toContain("Not configured");
    expect(v.metrics.map((m) => m.value)).toEqual(["Not configured", "Not configured"]);
  });
  it("scopes Paddle GETs to a local subscription and returns only whitelisted fields", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({
        data: [
          {
            id: txn,
            subscription_id: sub,
            status: "completed",
            currency_code: "JPY",
            created_at: "2026-12-19T00:00:00Z",
            details: { totals: { total: "123" } },
            custom_data: { token: "do-not-expose" },
            customer: { email: "private@example.com" },
          },
        ],
        meta: { pagination: { has_more: true, next: "https://untrusted.invalid/" } },
      }),
    );
    const { addFinance } = await import("../lib/admin/finance");
    const v = view("payments");
    await addFinance(v, sub, env);
    const [url, init] = fetch.mock.calls[0];
    expect(String(url)).toContain("https://sandbox-api.paddle.com/transactions?");
    expect(new URL(String(url)).searchParams.get("subscription_id")).toBe(sub);
    expect(init).toMatchObject({ method: "GET", redirect: "error", cache: "no-store" });
    expect(v.rows[0].values).toContain("JPY 123 (123 minor units)");
    expect(JSON.stringify(v)).not.toMatch(/do-not-expose|private@example|pdl_sdbx|untrusted/);
    expect(fetch).toHaveBeenCalledOnce();
    expect(v.notices.join(" ")).toContain("More records exist");
  });
  it("shows pending and rejected refund observations without claiming money was refunded", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({
        data: ["pending_approval", "rejected"].map((status, i) => ({
          id: i ? `adj_${"d".repeat(26)}` : adj,
          subscription_id: sub,
          action: "refund",
          type: "full",
          status,
          currency_code: "USD",
          totals: { total: "500" },
        })),
      }),
    );
    const { addFinance } = await import("../lib/admin/finance");
    const v = view("refunds");
    await addFinance(v, sub, env);
    expect(String(fetch.mock.calls[0][0])).toContain("/adjustments?");
    expect(v.rows.map((row) => row.values[0])).toEqual(["pending_approval", "rejected"]);
    expect(v.notices.join(" ")).toContain("not unsubmitted support requests");
  });
  it("rejects cross-subscription and oversized provider lists instead of exposing them", async () => {
    const { addFinance } = await import("../lib/admin/finance");
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({ data: [{ id: txn, subscription_id: `sub_${"z".repeat(26)}` }] }),
    );
    const v = view("payments");
    await addFinance(v, sub, env);
    expect(v.rows).toEqual([]);
    expect(v.columns).toEqual([]);
    expect(v.notices.join(" ")).toContain("unavailable");
    const fetch = vi.mocked(globalThis.fetch);
    fetch.mockResolvedValue(
      Response.json({
        data: Array.from({ length: 26 }, () => ({ id: txn, subscription_id: sub })),
      }),
    );
    const other = view("payments");
    await addFinance(other, sub, {
      ...env,
      ADMIN_PADDLE_READ_API_KEY: "pdl_sdbx_apikey_second-fixture",
    });
    expect(other.rows).toEqual([]);
    expect(other.notices.join(" ")).toContain("unavailable");
  });
  it("keeps access errors and their secret response body out of the UI and logs", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("sensitive-provider-error", { status: 403 }),
    );
    const log = vi.spyOn(console, "error");
    const { addFinance } = await import("../lib/admin/finance");
    const v = view("payments");
    await addFinance(v, sub, env);
    expect(v.notices.join(" ")).toContain("access denied");
    expect(JSON.stringify(v)).not.toContain("sensitive-provider-error");
    expect(log).not.toHaveBeenCalled();
  });
  it("rejects key/environment mismatches without a network request", async () => {
    const fetch = vi.spyOn(globalThis, "fetch");
    const { addFinance } = await import("../lib/admin/finance");
    const v = view("payments");
    await addFinance(v, sub, { ...env, ADMIN_PADDLE_ENVIRONMENT: "production" });
    expect(fetch).not.toHaveBeenCalled();
    expect(v.notices.join(" ")).toContain("Invalid monitoring configuration");
  });
  it("deduplicates simultaneous reads, bounds freshness and invalidates after credential rotation", async () => {
    vi.useFakeTimers();
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => Response.json({ data: [] }));
    const { providerRead } = await import("../lib/admin/provider-read");
    const url = new URL("https://api.paddle.com/transactions");
    await Promise.all([
      providerRead(url, "Bearer fixture-one"),
      providerRead(url, "Bearer fixture-one"),
    ]);
    expect(fetch).toHaveBeenCalledOnce();
    await providerRead(url, "Bearer fixture-two");
    expect(fetch).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(30_001);
    await providerRead(url, "Bearer fixture-one");
    expect(fetch).toHaveBeenCalledTimes(3);
  });
  it("rejects alternate origins before fetching and limits chunked response bytes", async () => {
    const fetch = vi.spyOn(globalThis, "fetch");
    const { providerRead } = await import("../lib/admin/provider-read");
    await expect(providerRead(new URL("https://example.com/"), "Bearer fixture")).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
    const cancel = vi.fn();
    fetch.mockResolvedValue(
      new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(new Uint8Array(512 * 1024));
            c.enqueue(new Uint8Array(1));
          },
          cancel,
        }),
      ),
    );
    await expect(
      providerRead(new URL("https://api.paddle.com/transactions"), "Bearer fixture"),
    ).rejects.toThrow();
    expect(cancel).toHaveBeenCalledOnce();
  });
  it("shows stopped Fly machines and allocated memory without declaring runtime health or cost", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json([
        {
          id: "abc123",
          state: "stopped",
          region: "nrt",
          config: { guest: { memory_mb: 512 }, env: { SECRET: "do-not-expose" } },
        },
      ]),
    );
    const { addInfrastructure } = await import("../lib/admin/infrastructure");
    const v = view("services");
    await addInfrastructure(v, {
      NODE_ENV: "test",
      ADMIN_FLY_APP: "fixture-realtime",
      ADMIN_FLY_READ_TOKEN: "fixture-read-token",
    });
    expect(new URL(String(fetch.mock.calls[0][0])).hostname).toBe("api.machines.dev");
    expect(v.rows[0].values).toEqual(["nrt", "stopped", "512", "Not reported"]);
    expect(JSON.stringify(v)).not.toContain("do-not-expose");
    expect(v.notices.join(" ")).toContain("not measured usage");
  });
  it("uses Upstash management stats, preserves zero and reports missing metrics as unknown", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({
        total_monthly_requests: 0,
        current_storage: 2048,
        total_monthly_billing: 1.25,
        password: "do-not-expose",
      }),
    );
    const { addInfrastructure } = await import("../lib/admin/infrastructure");
    const v = view("services");
    await addInfrastructure(v, {
      NODE_ENV: "test",
      ADMIN_UPSTASH_DATABASE_ID: "fixture-db",
      ADMIN_UPSTASH_EMAIL: "monitor@example.com",
      ADMIN_UPSTASH_API_KEY: "fixture-only",
    });
    expect(new URL(String(fetch.mock.calls[0][0])).href).toBe(
      "https://api.upstash.com/v2/redis/stats/fixture-db?period=1h",
    );
    expect(v.metrics.find((m) => m.label === "Upstash monthly requests")?.value).toBe("0");
    expect(v.metrics.find((m) => m.label.includes("bandwidth"))?.value).toBe("Not recorded");
    expect(v.metrics.find((m) => m.label === "Upstash monthly billing")?.value).toBe("1.25");
    expect(JSON.stringify(v)).not.toContain("do-not-expose");
  });
  it("does not turn infrastructure network failures into healthy or empty success", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("sensitive-network-details"));
    const { addInfrastructure } = await import("../lib/admin/infrastructure");
    const v = view("services");
    await addInfrastructure(v, {
      NODE_ENV: "test",
      ADMIN_FLY_APP: "fixture-app",
      ADMIN_FLY_READ_TOKEN: "fixture-token",
      ADMIN_UPSTASH_DATABASE_ID: "fixture-db",
      ADMIN_UPSTASH_EMAIL: "fixture@example.com",
      ADMIN_UPSTASH_API_KEY: "fixture-key",
    });
    expect(v.metrics.map((m) => m.value)).toEqual(["Unavailable", "Unavailable"]);
    expect(v.columns).toEqual([]);
    expect(JSON.stringify(v)).not.toContain("sensitive-network-details");
  });
  it("formats minor units exactly for zero-, two- and three-decimal currencies", async () => {
    const { providerAmount } = await import("../lib/admin/finance");
    expect(providerAmount("123", "JPY")).toBe("JPY 123 (123 minor units)");
    expect(providerAmount("500", "USD")).toBe("USD 5.00 (500 minor units)");
    expect(providerAmount("1234", "KWD")).toBe("KWD 1.234 (1234 minor units)");
    expect(providerAmount("900719925474099312", "USD")).toContain("9,007,199,254,740,993.12");
    for (const invalid of [NaN, Infinity, 500, "1.25", "-1", "9".repeat(31)])
      expect(providerAmount(invalid, "USD")).toBe("Not reported");
  });
});
