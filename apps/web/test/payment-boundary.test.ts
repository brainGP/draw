import { beforeEach, describe, expect, it, vi } from "vitest";
import { Types } from "mongoose";
const state = vi.hoisted(() => ({
  connect: vi.fn(),
  transaction: vi.fn(),
  findSub: vi.fn(),
  findUser: vi.fn(),
  updateUser: vi.fn(),
  exists: vi.fn(),
  updateSub: vi.fn(),
  record: vi.fn(),
  cancel: vi.fn(),
}));
vi.mock("@/lib/db/connect", () => ({ connectDB: state.connect }));
vi.mock("@/models/Subscription", () => ({
  Subscription: { findOne: state.findSub, exists: state.exists, updateOne: state.updateSub },
}));
vi.mock("@/models/User", () => ({
  User: { findById: state.findUser, updateOne: state.updateUser },
}));
vi.mock("@/lib/billing/subscriptions", () => ({
  recordSubscription: state.record,
  revokeProviderSubscription: vi.fn(),
}));
vi.mock("@/lib/billing/paddle/lifecycle", () => ({
  finishPaddleCancellation: state.cancel,
  recoverCheckoutTransaction: vi.fn(),
}));
import { handlePaddleEvent, RetryLater } from "@/lib/billing/paddle/webhook";
import type { PaddleConfig } from "@/lib/billing/paddle/config";

const owner = new Types.ObjectId("a".repeat(24)),
  session = { attempt: 1 };
const subId = `sub_${"a".repeat(26)}`;
const config: PaddleConfig = {
  environment: "sandbox",
  apiBase: "https://sandbox-api.paddle.com",
  apiKey: "fixture-only",
  webhookSecret: "fixture-only",
  clientToken: "fixture-only",
  productId: "fixture-product",
  prices: { month: "fixture-month", year: "fixture-year" },
};
const reservation = { token: "server-intent-fixture", interval: "month", environment: "sandbox" };
const raw = () => ({
  id: subId,
  status: "active",
  custom_data: { userId: String(owner), checkoutId: reservation.token },
  started_at: "2026-01-01T00:00:00Z",
  current_billing_period: { starts_at: "2026-12-01T00:00:00Z", ends_at: "2027-01-01T00:00:00Z" },
  items: [
    {
      quantity: 1,
      price: {
        id: "fixture-month",
        product_id: config.productId,
        billing_cycle: { interval: "month", frequency: 1 },
      },
    },
  ],
});
const event = (data = raw()) => ({
  event_type: "subscription.created",
  occurred_at: "2026-12-19T00:00:00Z",
  data,
});
function query(value: unknown) {
  const q = { select: vi.fn(), session: vi.fn(), lean: vi.fn().mockResolvedValue(value) };
  q.select.mockReturnValue(q);
  q.session.mockReturnValue(q);
  return q;
}
beforeEach(() => {
  vi.resetAllMocks();
  state.connect.mockResolvedValue({ connection: { transaction: state.transaction } });
  state.transaction.mockImplementation(async (callback) => callback(session));
  state.findSub.mockReturnValue(query(null));
  state.findUser.mockReturnValue(query({ billingCheckout: reservation }));
  state.record.mockResolvedValue({ applied: true });
  state.exists.mockResolvedValue(false);
  state.updateUser.mockResolvedValue({ matchedCount: 1 });
});

describe("verified-event business admission (service-free; not a MongoDB transaction test)", () => {
  it("records and consumes a server reservation using the same transaction session", async () => {
    expect(await handlePaddleEvent(event(), config)).toEqual({ outcome: "applied" });
    expect(state.record).toHaveBeenCalledWith(
      expect.objectContaining({ userId: owner, plan: "pro_monthly" }),
      session,
    );
    expect(state.updateUser).toHaveBeenCalledWith(
      { _id: owner, "billingCheckout.token": reservation.token },
      { $set: { billingCheckout: null } },
      { session },
    );
    expect(state.record.mock.invocationCallOrder[0]).toBeLessThan(
      state.updateUser.mock.invocationCallOrder[0],
    );
  });
  it("rejects an unbound new subscription before entitlement or reservation writes", async () => {
    state.findUser.mockReturnValue(query({ billingCheckout: null }));
    await expect(handlePaddleEvent(event(), config)).rejects.toBeInstanceOf(RetryLater);
    expect(state.record).not.toHaveBeenCalled();
    expect(state.updateUser).not.toHaveBeenCalled();
    expect(state.cancel).not.toHaveBeenCalled();
  });
  it("keeps known subscriptions renewable with their existing catalog prices", async () => {
    state.findSub.mockReturnValue(query({ userId: owner }));
    const data = raw();
    data.items[0].price.id = "legacy-catalog-price";
    expect(await handlePaddleEvent(event(data), config)).toEqual({ outcome: "applied" });
    expect(state.findUser).not.toHaveBeenCalled();
    expect(state.record).toHaveBeenCalledOnce();
    expect(state.updateUser).not.toHaveBeenCalled(); // An old subscription cannot consume a new checkout.
  });
  it("will not change an existing subscription's owner or cancel it on a mismatched claim", async () => {
    state.findSub.mockReturnValue(query({ userId: new Types.ObjectId("b".repeat(24)) }));
    await expect(handlePaddleEvent(event(), config)).rejects.toThrow("binding differs");
    expect(state.record).not.toHaveBeenCalled();
    expect(state.cancel).not.toHaveBeenCalled();
  });
  it("retains the existing deleted-account cancellation path without granting access", async () => {
    state.findUser.mockReturnValue(query(null));
    expect(await handlePaddleEvent(event(), config)).toMatchObject({ outcome: "ignored" });
    expect(state.record).not.toHaveBeenCalled();
    expect(state.cancel).toHaveBeenCalledWith(config, subId);
  });
  it("reloads checkout admission when the transaction callback is retried", async () => {
    const second = { attempt: 2 };
    state.transaction.mockImplementation(async (callback) => {
      await callback(session); // Simulated aborted attempt: no claim of real rollback evidence.
      state.findUser.mockReturnValue(query({ billingCheckout: null }));
      return callback(second);
    });
    await expect(handlePaddleEvent(event(), config)).rejects.toBeInstanceOf(RetryLater);
    expect(state.findSub).toHaveBeenCalledTimes(2);
    expect(state.findUser).toHaveBeenCalledTimes(2);
    expect(state.record).toHaveBeenCalledTimes(1);
  });
  it("does not acknowledge success if reservation consumption fails", async () => {
    state.updateUser.mockRejectedValue(new Error("synthetic write interruption"));
    await expect(handlePaddleEvent(event(), config)).rejects.toThrow(
      "synthetic write interruption",
    );
    expect(state.cancel).not.toHaveBeenCalled();
  });
});
