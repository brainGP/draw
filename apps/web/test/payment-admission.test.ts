import { describe, expect, it } from "vitest";
import { checkoutAdmissionProblem } from "@/lib/billing/paddle/admission";

const config = {
  environment: "sandbox" as const,
  productId: "fixture-product",
  prices: { month: "fixture-month", year: "fixture-year" },
};
const intent = { token: "server-intent-fixture", interval: "month", environment: "sandbox" };
const raw = () => ({
  custom_data: { checkoutId: intent.token },
  items: [
    {
      quantity: 1,
      price: {
        id: config.prices.month,
        product_id: config.productId,
        billing_cycle: { interval: "month", frequency: 1 },
      },
    },
  ],
});
describe("new subscription admission", () => {
  it("accepts exactly the server-reserved monthly and yearly purchases", () => {
    expect(checkoutAdmissionProblem(raw(), intent, "pro_monthly", config)).toBeNull();
    const year = raw();
    year.items[0].price.id = config.prices.year;
    year.items[0].price.billing_cycle.interval = "year";
    expect(
      checkoutAdmissionProblem(year, { ...intent, interval: "year" }, "pro_yearly", config),
    ).toBeNull();
  });
  it("refuses absent, consumed, unrelated or cross-environment reservations", () => {
    for (const reservation of [
      null,
      {},
      { ...intent, token: "other-intent" },
      { ...intent, environment: "production" },
    ])
      expect(checkoutAdmissionProblem(raw(), reservation, "pro_monthly", config)).not.toBeNull();
    expect(checkoutAdmissionProblem({}, intent, "pro_monthly", config)).not.toBeNull();
  });
  it("requires the reserved catalog price, product, cycle, quantity and single line item", () => {
    const item = raw().items[0];
    const variants = [
      { ...item, quantity: 2 },
      { ...item, quantity: undefined },
      { ...item, price: { ...item.price, id: "unapproved-price" } },
      { ...item, price: { ...item.price, product_id: "unrelated-product" } },
      { ...item, price: { ...item.price, billing_cycle: { interval: "month", frequency: 2 } } },
    ];
    for (const value of variants)
      expect(
        checkoutAdmissionProblem({ ...raw(), items: [value] }, intent, "pro_monthly", config),
      ).not.toBeNull();
    expect(
      checkoutAdmissionProblem({ ...raw(), items: [item, item] }, intent, "pro_monthly", config),
    ).not.toBeNull();
    expect(checkoutAdmissionProblem(raw(), intent, "pro_yearly", config)).not.toBeNull();
  });
});
