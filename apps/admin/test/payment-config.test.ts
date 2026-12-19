import { expect, it } from "vitest";
import { paymentConfig } from "../lib/admin/payment-actions";

it("financial writes default off and never fall back to monitoring/checkout credentials", () => {
  for (const env of [
    {},
    {
      ADMIN_PADDLE_ENVIRONMENT: "sandbox",
      ADMIN_PADDLE_READ_API_KEY: "pdl_sdbx_apikey_fixture",
      PADDLE_API_KEY: "pdl_sdbx_apikey_fixture",
      ADMIN_PADDLE_WRITES_ENABLED: "true",
    },
  ])
    expect(() => paymentConfig(env)).toThrow("Financial actions require");
});
it("rejects environment/key mismatches and requires explicit enablement", () => {
  for (const patch of [
    { ADMIN_PADDLE_ENVIRONMENT: "production" },
    { ADMIN_PADDLE_WRITES_ENABLED: "false" },
    { ADMIN_PADDLE_WRITE_API_KEY: "pdl_live_apikey_fixture" },
    { ADMIN_PADDLE_ENVIRONMENT: "unknown" },
  ])
    expect(() =>
      paymentConfig({
        ADMIN_PADDLE_ENVIRONMENT: "sandbox",
        ADMIN_PADDLE_WRITE_API_KEY: "pdl_sdbx_apikey_fixture",
        ADMIN_PADDLE_WRITES_ENABLED: "true",
        ...patch,
      }),
    ).toThrow();
});
it("uses only the fixed environment origin with the dedicated write credential", () => {
  expect(
    paymentConfig({
      ADMIN_PADDLE_ENVIRONMENT: "sandbox",
      ADMIN_PADDLE_WRITE_API_KEY: "pdl_sdbx_apikey_fixture",
      ADMIN_PADDLE_WRITES_ENABLED: "true",
    }),
  ).toMatchObject({ environment: "sandbox", base: "https://sandbox-api.paddle.com" });
  expect(
    paymentConfig({
      ADMIN_PADDLE_ENVIRONMENT: "production",
      ADMIN_PADDLE_WRITE_API_KEY: "pdl_live_apikey_fixture",
      ADMIN_PADDLE_WRITES_ENABLED: "true",
    }),
  ).toMatchObject({ environment: "production", base: "https://api.paddle.com" });
});
