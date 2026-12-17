import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import mongoose, { Types } from "mongoose";
import { entitlementClock } from "@/lib/billing/clock";
import { setBillingSnapshot } from "@/lib/billing/gate";
import { getPlanOverview } from "@/lib/billing/overview";
import { deriveBillingSnapshot, type SubscriptionPeriod } from "@/lib/billing/periods";
import { FREE_LIMITS, PRO_LIMITS } from "@/lib/billing/plans";
import {
  recordSubscription,
  revokeSubscription,
  syncBilling,
  type SubscriptionInput,
} from "@/lib/billing/subscriptions";
import { Subscription, type SubscriptionStatus } from "@/models/Subscription";
import { User } from "@/models/User";
import { makeUser, startReplSet } from "./helpers/replset";

/**
 * Stage C3, step 2: the provider-agnostic subscription record. Rows say who has Pro, from when
 * to when, how it stands and where it came from; `User.billing`, which every limit reads, is
 * derived from them in the same transaction. Accounts without rows keep their stored plan.
 */
let env: Awaited<ReturnType<typeof startReplSet>>;
beforeAll(async () => {
  env = await startReplSet("drawtogether_subscriptions_test");
}, 120_000);
afterAll(async () => {
  await env?.stop();
});

const DAY = 24 * 60 * 60 * 1000;
let NOW: Date;
const at = (ms: number) => new Date(NOW.getTime() + ms);
const pinClock = (d: Date) => vi.spyOn(entitlementClock, "now").mockReturnValue(d);

beforeEach(async () => {
  await env.reset();
  vi.restoreAllMocks();
  NOW = new Date(Date.now());
  pinClock(NOW);
});

const oid = (id: string) => new Types.ObjectId(id);
const manual = (userId: string, startsAt: Date, endsAt: Date): SubscriptionInput => ({
  userId: oid(userId),
  plan: "pro_monthly",
  status: "active",
  source: "manual",
  startsAt,
  endsAt,
});
const fromProvider = (
  userId: string,
  endsAt: Date,
  status: SubscriptionStatus = "active",
): SubscriptionInput => ({
  userId: oid(userId),
  plan: "pro_monthly",
  status,
  source: "provider",
  provider: "testpay",
  externalId: "sub_123",
  startsAt: at(-DAY),
  endsAt,
});
const billingOf = async (id: string) =>
  (await User.findById(id).select({ billing: 1 }).lean())?.billing;

describe("deriveBillingSnapshot", () => {
  const row = (p: Partial<SubscriptionPeriod>): SubscriptionPeriod => ({
    plan: "pro_monthly",
    status: "active",
    startsAt: at(-DAY),
    endsAt: at(DAY),
    ...p,
  });
  const FREE = { plan: "free", proUntil: null };

  it("is Free with no rows, or with no row that gives Pro at now", () => {
    expect(deriveBillingSnapshot([], NOW)).toEqual(FREE);
    for (const r of [
      row({ status: "revoked" }),
      row({ status: "past_due" }),
      row({ status: undefined }),
      row({ plan: "free" }),
      row({ plan: "pro" }),
      row({ startsAt: at(1), endsAt: at(DAY) }), // not started yet
      row({ startsAt: at(-2 * DAY), endsAt: NOW }), // ends exactly now
      row({ startsAt: at(-2 * DAY), endsAt: at(-1) }),
      row({ startsAt: at(-DAY).toISOString() }),
      row({ endsAt: at(DAY).getTime() }),
      row({ endsAt: new Date(Number.NaN) }),
      row({ startsAt: at(DAY), endsAt: at(-DAY) }), // ends before it starts
    ]) {
      expect(deriveBillingSnapshot([r], NOW)).toEqual(FREE);
    }
  });

  it("gives Pro until the period ends, from its start inclusive, active or canceled", () => {
    expect(deriveBillingSnapshot([row({ plan: "pro_3m" })], NOW)).toEqual({
      plan: "pro_3m",
      proUntil: at(DAY),
    });
    expect(deriveBillingSnapshot([row({ status: "canceled", startsAt: NOW })], NOW)).toEqual({
      plan: "pro_monthly",
      proUntil: at(DAY),
    });
  });

  it("carries Pro across back-to-back and overlapping periods, but not across a gap", () => {
    const rows = [
      row({ startsAt: at(40 * DAY), endsAt: at(70 * DAY) }), // after a gap
      row({ plan: "pro_3m", startsAt: at(5 * DAY), endsAt: at(35 * DAY) }), // back to back
      row({ startsAt: at(-10 * DAY), endsAt: at(5 * DAY) }),
      row({ status: "revoked", startsAt: at(-DAY), endsAt: at(100 * DAY) }),
      row({ startsAt: at(DAY), endsAt: at(20 * DAY) }), // inside the run
    ];
    expect(deriveBillingSnapshot(rows, NOW)).toEqual({ plan: "pro_3m", proUntil: at(35 * DAY) });
  });
});

describe("recordSubscription", () => {
  it("gives Pro for a manual grant, stores the snapshot and takes the owner gate", async () => {
    const ada = await makeUser("Ada", 3);
    const res = await recordSubscription(manual(ada, NOW, at(30 * DAY)));

    expect(res).toMatchObject({ pro: true, proUntil: at(30 * DAY), limits: PRO_LIMITS });
    expect(await billingOf(ada)).toEqual({ plan: "pro_monthly", proUntil: at(30 * DAY) });
    expect((await User.findById(ada).lean())?.entitlementGate).toBeGreaterThanOrEqual(1);
    expect(await getPlanOverview(ada)).toMatchObject({
      pro: true,
      usage: { projects: 3, openRooms: 0 },
    });
    const rows = await Subscription.find({ userId: oid(ada) }).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0]._id.equals(res!.subscriptionId)).toBe(true);
    expect(rows[0]).toMatchObject({
      source: "manual",
      status: "active",
      provider: null,
      externalId: null,
    });
  });

  it("updates a provider's subscription in place when it is reported again", async () => {
    const ada = await makeUser("Ada");
    const first = await recordSubscription(fromProvider(ada, at(30 * DAY)));
    // Renewed for another period.
    const renewed = await recordSubscription(fromProvider(ada, at(60 * DAY)));
    expect(renewed?.subscriptionId.equals(first!.subscriptionId)).toBe(true);
    expect(renewed).toMatchObject({ pro: true, proUntil: at(60 * DAY) });
    expect(await Subscription.countDocuments({ userId: oid(ada) })).toBe(1);

    // Cancelled: no renewal, Pro stays until the end.
    await recordSubscription(fromProvider(ada, at(60 * DAY), "canceled"));
    expect(await billingOf(ada)).toEqual({ plan: "pro_monthly", proUntil: at(60 * DAY) });

    // Revoked by the provider: Free now.
    const revoked = await recordSubscription(fromProvider(ada, at(60 * DAY), "revoked"));
    expect(revoked).toMatchObject({ pro: false, proUntil: null, limits: FREE_LIMITS });
    expect(await billingOf(ada)).toEqual({ plan: "free", proUntil: null });
    expect(await Subscription.countDocuments({})).toBe(1);
  });

  it("never moves a provider's subscription to another account", async () => {
    const ada = await makeUser("Ada");
    const bob = await makeUser("Bob");
    await recordSubscription(fromProvider(ada, at(30 * DAY)));
    const bobBefore = await billingOf(bob);

    await expect(recordSubscription(fromProvider(bob, at(90 * DAY)))).rejects.toThrow(
      /another account/,
    );
    expect(await billingOf(bob)).toEqual(bobBefore);
    expect(await billingOf(ada)).toEqual({ plan: "pro_monthly", proUntil: at(30 * DAY) });
    expect(await Subscription.countDocuments({ userId: oid(bob) })).toBe(0);
  });

  it("keeps Pro stored before subscriptions: no rows leave it alone, the first row adopts it", async () => {
    const ada = await makeUser("Ada");
    await setBillingSnapshot(oid(ada), { plan: "pro_3m", proUntil: at(90 * DAY) });
    const before = await User.findById(ada).lean();

    expect(await syncBilling(oid(ada))).toMatchObject({ pro: true, proUntil: at(90 * DAY) });
    expect(await User.findById(ada).lean()).toEqual(before); // nothing written

    const res = await recordSubscription(manual(ada, NOW, at(30 * DAY)));
    expect(res).toMatchObject({ pro: true, proUntil: at(90 * DAY) });
    expect(await billingOf(ada)).toEqual({ plan: "pro_3m", proUntil: at(90 * DAY) });
    const legacy = await Subscription.findOne({ userId: oid(ada), source: "legacy" }).lean();
    expect(legacy).toMatchObject({
      plan: "pro_3m",
      status: "canceled",
      startsAt: NOW,
      endsAt: at(90 * DAY),
    });
  });

  it("doesn't adopt a stored plan that has already run out", async () => {
    const ada = await makeUser("Ada");
    await setBillingSnapshot(oid(ada), { plan: "pro_monthly", proUntil: at(DAY) });
    pinClock(at(2 * DAY));

    await recordSubscription(manual(ada, at(2 * DAY), at(10 * DAY)));
    expect(await Subscription.countDocuments({ userId: oid(ada), source: "legacy" })).toBe(0);
    expect(await billingOf(ada)).toEqual({ plan: "pro_monthly", proUntil: at(10 * DAY) });
  });

  it("counts a period recorded ahead of time once it is synced at its start", async () => {
    const ada = await makeUser("Ada");
    expect(await recordSubscription(manual(ada, at(10 * DAY), at(40 * DAY)))).toMatchObject({
      pro: false,
    });
    expect(await billingOf(ada)).toEqual({ plan: "free", proUntil: null });

    pinClock(at(10 * DAY));
    expect(await syncBilling(oid(ada))).toMatchObject({ pro: true, proUntil: at(40 * DAY) });
    expect(await getPlanOverview(ada)).toMatchObject({ pro: true });

    // Pro ends on time with no sync: the stored proUntil is enough.
    pinClock(at(40 * DAY));
    expect(await getPlanOverview(ada)).toMatchObject({ pro: false, limits: FREE_LIMITS });
  });

  it("refuses malformed input before writing anything", async () => {
    const ada = await makeUser("Ada");
    const before = await billingOf(ada);
    const good = manual(ada, NOW, at(DAY));
    const bad: unknown[] = [
      null,
      "pro",
      { ...good, userId: ada },
      { ...good, plan: "free" },
      { ...good, plan: "pro_lifetime" },
      { ...good, status: "past_due" },
      { ...good, startsAt: NOW.toISOString() },
      { ...good, endsAt: new Date(Number.NaN) },
      { ...good, endsAt: NOW },
      { ...good, source: "legacy" },
      { ...good, source: undefined },
      { ...good, provider: "testpay" },
      { ...fromProvider(ada, at(DAY)), provider: "TestPay" },
      { ...fromProvider(ada, at(DAY)), provider: undefined },
      { ...fromProvider(ada, at(DAY)), externalId: "" },
      { ...fromProvider(ada, at(DAY)), externalId: "x".repeat(201) },
      { ...fromProvider(ada, at(DAY)), externalId: { $ne: null } },
    ];
    for (const input of bad) {
      await expect(recordSubscription(input as SubscriptionInput)).rejects.toThrow(TypeError);
    }
    expect(await Subscription.countDocuments({})).toBe(0);
    expect(await billingOf(ada)).toEqual(before);
  });

  it("returns null and writes nothing for an account or row that doesn't exist", async () => {
    const ghost = new Types.ObjectId().toString();
    expect(await recordSubscription(manual(ghost, NOW, at(DAY)))).toBeNull();
    expect(await revokeSubscription(new Types.ObjectId())).toBeNull();
    expect(await syncBilling(new Types.ObjectId())).toBeNull();
    expect(await Subscription.countDocuments({})).toBe(0);
  });

  it("joins the caller's transaction and rolls back with it", async () => {
    const ada = await makeUser("Ada");
    const before = await billingOf(ada);
    await expect(
      mongoose.connection.transaction(async (session) => {
        await recordSubscription(manual(ada, NOW, at(DAY)), session);
        throw new Error("caller failed");
      }),
    ).rejects.toThrow("caller failed");
    expect(await Subscription.countDocuments({})).toBe(0);
    expect(await billingOf(ada)).toEqual(before);

    const loose = await mongoose.startSession();
    try {
      await expect(recordSubscription(manual(ada, NOW, at(DAY)), loose)).rejects.toThrow(
        /inside a transaction/,
      );
    } finally {
      await loose.endSession();
    }
  });
});

describe("revokeSubscription", () => {
  it("takes back one row's Pro and keeps what the other rows give", async () => {
    const ada = await makeUser("Ada");
    const long = await recordSubscription(manual(ada, at(-DAY), at(30 * DAY)));
    const short = await recordSubscription(manual(ada, at(-DAY), at(10 * DAY)));
    expect(await billingOf(ada)).toEqual({ plan: "pro_monthly", proUntil: at(30 * DAY) });

    expect(await revokeSubscription(long!.subscriptionId)).toMatchObject({
      pro: true,
      proUntil: at(10 * DAY),
    });
    expect(await revokeSubscription(short!.subscriptionId)).toMatchObject({
      pro: false,
      proUntil: null,
    });
    expect(await billingOf(ada)).toEqual({ plan: "free", proUntil: null });
    // Rows stay as the record; only their status changes.
    expect(await Subscription.countDocuments({ userId: oid(ada), status: "revoked" })).toBe(2);
  });
});
