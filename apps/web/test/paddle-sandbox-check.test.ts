import { describe, expect, it, vi } from "vitest";
import { sandboxSettings, sandboxReadProbe } from "../scripts/paddle-sandbox-check.mjs";
const settings = {
  PADDLE_ENVIRONMENT: "sandbox",
  PADDLE_API_KEY: "pdl_sdbx_apikey_test_only",
  PADDLE_CLIENT_TOKEN: "test_testonly",
  PADDLE_WEBHOOK_SECRET: "test-only-webhook-secret",
  PADDLE_PRO_PRODUCT_ID: `pro_${"1".repeat(26)}`,
  PADDLE_PRICE_PRO_MONTHLY: `pri_${"1".repeat(26)}`,
  PADDLE_PRICE_PRO_YEARLY: `pri_${"2".repeat(26)}`,
};
const text = (over = {}) =>
  Object.entries({ ...settings, ...over })
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");
describe("sandbox preflight safety", () => {
  it("refuses missing, live or mixed credentials without leaking their values", () => {
    for (const over of [
      { PADDLE_ENVIRONMENT: "production" },
      { PADDLE_API_KEY: "pdl_live_apikey_secretvalue" },
      { PADDLE_CLIENT_TOKEN: "live_secretvalue" },
    ]) {
      expect(() => sandboxSettings(text(over))).toThrow(/Sandbox configuration/);
      try {
        sandboxSettings(text(over));
      } catch (err) {
        expect(String(err)).not.toContain("secretvalue");
      }
    }
    expect(() => sandboxSettings("")).toThrow();
    expect(sandboxSettings(text()).PADDLE_ENVIRONMENT).toBe("sandbox");
    expect(
      sandboxSettings(
        text({ MONGODB_URI: "must-not-propagate", PADDLE_UNKNOWN_KEY: "must-not-propagate" }),
      ),
    ).not.toHaveProperty("MONGODB_URI");
    expect(sandboxSettings(text({ PADDLE_UNKNOWN_KEY: "must-not-propagate" }))).not.toHaveProperty(
      "PADDLE_UNKNOWN_KEY",
    );
  });
  it("only reads the sandbox host and does not print returned records", async () => {
    const request = vi
      .fn()
      .mockImplementation(async () => Response.json({ data: [{ secret: "do-not-log" }] }));
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await sandboxReadProbe(sandboxSettings(text()), request);
      expect(request.mock.calls.map(([url]) => url)).toEqual([
        "https://sandbox-api.paddle.com/transactions?per_page=1",
        "https://sandbox-api.paddle.com/subscriptions?per_page=1",
      ]);
      expect(JSON.stringify(log.mock.calls)).not.toContain("do-not-log");
    } finally {
      log.mockRestore();
    }
  });
});
