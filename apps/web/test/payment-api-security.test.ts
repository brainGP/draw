import { afterEach, expect, it, vi } from "vitest";
import {
  createCheckoutTransaction,
  createPortalLink,
  isPaddleLink,
} from "@/lib/billing/paddle/api";
import type { PaddleConfig } from "@/lib/billing/paddle/config";

const config: PaddleConfig = {
  environment: "sandbox",
  apiBase: "https://sandbox-api.paddle.com",
  apiKey: "fixture-only",
  webhookSecret: "fixture-only",
  clientToken: "fixture-only",
  productId: "fixture-product",
  prices: { month: "fixture-month", year: "fixture-year" },
};
const pid = (prefix: string) => `${prefix}_${"a".repeat(26)}`;
afterEach(() => vi.restoreAllMocks());
it("uses only server-owned catalog data, forbids redirects and keeps requests uncached", async () => {
  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(Response.json({ data: { id: pid("txn") } }));
  await createCheckoutTransaction(config, "a".repeat(24), "month", "server-reservation");
  expect(fetch).toHaveBeenCalledWith(
    "https://sandbox-api.paddle.com/transactions",
    expect.objectContaining({
      redirect: "error",
      cache: "no-store",
      signal: expect.any(AbortSignal),
    }),
  );
  const options = fetch.mock.calls[0][1]!;
  expect(JSON.parse(options.body as string)).toEqual({
    items: [{ price_id: "fixture-month", quantity: 1 }],
    custom_data: { userId: "a".repeat(24), checkoutId: "server-reservation" },
  });
});
it("restricts provider portal URLs to standard HTTPS Paddle destinations", () => {
  expect(isPaddleLink("https://customer-portal.paddle.com/overview")).toBe(true);
  expect(isPaddleLink("https://sandbox-customer-portal.paddle.com/overview")).toBe(true);
  for (const url of [
    "https://example.com/",
    "http://paddle.com/",
    "https://paddle.com:8443/",
    "not-a-url",
  ])
    expect(isPaddleLink(url)).toBe(false);
});
it("does not pass an unsupported provider redirect to the browser", async () => {
  vi.spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json({ data: { customer_id: pid("ctm") } }))
    .mockResolvedValueOnce(
      Response.json({ data: { urls: { general: { overview: "https://example.com/" } } } }),
    );
  await expect(createPortalLink(config, pid("sub"))).rejects.toMatchObject({ status: 502 });
});
