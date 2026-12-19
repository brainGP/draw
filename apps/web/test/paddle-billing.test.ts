import { createHmac } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Types } from "mongoose";
import type { CurrentUser } from "@/lib/auth/session";
import { paddleConfig, paddleConfigOrNull } from "@/lib/billing/paddle/config";
import {
  mapPaddleSubscription,
  PAST_DUE_GRACE_MS,
  verifyPaddleSignature,
} from "@/lib/billing/paddle/webhook";
import { recordSubscription } from "@/lib/billing/subscriptions";
import { Subscription } from "@/models/Subscription";
import { Project } from "@/models/Project";
import { runMaintenance } from "@/lib/maintenance/run";
import { deleteAccount } from "@/lib/users/delete-account";
import { retryPaddleCancellations } from "@/lib/billing/paddle/lifecycle";
import { User } from "@/models/User";
import { makeUser, startReplSet } from "./helpers/replset";

/**
 * Stage C3, step 3: selling Pro through Paddle (sandbox). Signatures, how Paddle's
 * subscriptions map to subscription rows, the webhook route end to end on an isolated replica
 * set, and the checkout and portal routes with Paddle's API faked. No real keys: every
 * value below is made up in the shape Paddle uses.
 */
const currentUser = vi.hoisted(() => ({ value: null as CurrentUser | null }));
vi.mock("@/lib/auth/session", () => ({
  getCurrentUser: async () => currentUser.value,
  requireUser: async () => currentUser.value,
}));
vi.mock("next/server", async (orig) => ({
  ...(await orig<typeof import("next/server")>()),
  connection: async () => {},
}));

const webhook = await import("@/app/api/billing/paddle/webhook/route");
const checkout = await import("@/app/api/billing/checkout/route");
const portal = await import("@/app/api/billing/portal/route");
const { billingLimiter } = await import("@/lib/api/rate-limit");

/** A Paddle-shaped id: prefix, underscore, 26 lowercase letters or digits. */
const pid = (prefix: string, n: number | string) => `${prefix}_${String(n).padStart(26, "0")}`;
const PRODUCT = pid("pro", 1);
const SECRET = "pdl_ntfset_vitest_only_not_a_real_secret";
const ENV = {
  PADDLE_ENVIRONMENT: "sandbox",
  PADDLE_API_KEY: "pdl_sdbx_apikey_vitestonlynotarealkey",
  PADDLE_WEBHOOK_SECRET: SECRET,
  PADDLE_CLIENT_TOKEN: "test_vitestonlynotarealtoken",
  PADDLE_PRO_PRODUCT_ID: PRODUCT,
  PADDLE_PRICE_PRO_MONTHLY: pid("pri", 1),
  PADDLE_PRICE_PRO_YEARLY: pid("pri", 2),
};
// Tests pass plain objects; ProcessEnv also requires NODE_ENV.
const asEnv = (env: Record<string, string>) => env as unknown as NodeJS.ProcessEnv;
const config = { productId: PRODUCT };
const CHECKOUT_FIXTURE = "00000000-0000-4000-8000-000000000001";

/** Explicit server-side purchase intent fixture; not client metadata treated as authority. */
async function reservePurchase(userId: string) {
  await User.updateOne(
    { _id: userId, billingCheckout: null },
    {
      $set: {
        billingCheckout: {
          token: CHECKOUT_FIXTURE,
          interval: "month",
          environment: "sandbox",
          transactionId: pid("txn", 1),
        },
      },
    },
  );
}
async function makeSubscriber(name: string) {
  const userId = await makeUser(name);
  await reservePurchase(userId);
  return userId;
}

const DAY = 24 * 60 * 60 * 1000;
const at = (ms: number) => new Date(Date.now() + ms);
const iso = (d: Date) => d.toISOString();

/** A Paddle subscription entity with the fields the app reads. */
function paddleSub(userId: string, over: Record<string, unknown> = {}) {
  return {
    id: pid("sub", 1),
    status: "active",
    custom_data: { userId, checkoutId: CHECKOUT_FIXTURE },
    started_at: iso(at(-DAY)),
    current_billing_period: { starts_at: iso(at(-DAY)), ends_at: iso(at(29 * DAY)) },
    billing_cycle: { interval: "month", frequency: 1 },
    scheduled_change: null,
    items: [
      {
        quantity: 1,
        status: "active",
        price: {
          id: pid("pri", 1),
          product_id: PRODUCT,
          billing_cycle: { interval: "month", frequency: 1 },
        },
      },
    ],
    ...over,
  };
}

describe("Paddle webhook signatures", () => {
  const body = '{"event_id":"evt_1"}';
  const sign = (raw: string, ts: number, secret = SECRET) =>
    createHmac("sha256", secret).update(`${ts}:${raw}`).digest("hex");
  const now = Date.now();
  const ts = Math.floor(now / 1000);

  it("accepts Paddle's ts/h1 signature over the raw body, and any of several h1 values", () => {
    expect(verifyPaddleSignature(`ts=${ts};h1=${sign(body, ts)}`, body, SECRET, now)).toBe(true);
    const rotated = `ts=${ts};h1=${sign(body, ts, "old-secret-0123456789")};h1=${sign(body, ts)}`;
    expect(verifyPaddleSignature(rotated, body, SECRET, now)).toBe(true);
  });

  it("refuses another secret, another body, an old timestamp or a malformed header", () => {
    const good = sign(body, ts);
    expect(
      verifyPaddleSignature(`ts=${ts};h1=${sign(body, ts, "x".repeat(20))}`, body, SECRET, now),
    ).toBe(false);
    expect(verifyPaddleSignature(`ts=${ts};h1=${good}`, `${body} `, SECRET, now)).toBe(false);
    expect(
      verifyPaddleSignature(`ts=${ts - 600};h1=${sign(body, ts - 600)}`, body, SECRET, now),
    ).toBe(false);
    for (const bad of [null, "", `h1=${good}`, `ts=${ts}`, `ts=abc;h1=${good}`, `ts=${ts};h1=zz`]) {
      expect(verifyPaddleSignature(bad, body, SECRET, now)).toBe(false);
    }
  });
});

describe("Paddle settings", () => {
  it("reads a complete sandbox set, and refuses missing values or mixed environments", () => {
    expect(paddleConfig(asEnv(ENV))).toMatchObject({
      environment: "sandbox",
      apiBase: "https://sandbox-api.paddle.com",
      prices: { month: pid("pri", 1), year: pid("pri", 2) },
    });
    expect(paddleConfigOrNull(asEnv({}))).toBeNull();
    expect(() => paddleConfig(asEnv({ ...ENV, PADDLE_ENVIRONMENT: "production" }))).toThrow(
      /other environment/,
    );
    expect(() => paddleConfig(asEnv({ ...ENV, PADDLE_PRICE_PRO_YEARLY: pid("pri", 1) }))).toThrow(
      /the same/,
    );
    // Problems name variables, never values.
    expect(() => paddleConfig(asEnv({ ...ENV, PADDLE_API_KEY: "secret-value" }))).toThrow(
      /^(?!.*secret-value).*PADDLE_API_KEY/,
    );
  });
});

describe("mapPaddleSubscription", () => {
  const userId = new Types.ObjectId().toString();
  const now = new Date();

  it("gives Pro until the period ends, monthly or yearly, and stops renewal on a scheduled cancel", () => {
    const sub = paddleSub(userId);
    expect(mapPaddleSubscription(sub, now, config)).toMatchObject({
      plan: "pro_monthly",
      status: "active",
      provider: "paddle",
      externalId: pid("sub", 1),
      endsAt: new Date(sub.current_billing_period.ends_at),
      eventAt: now,
    });
    const yearly = paddleSub(userId, {
      items: [
        { price: { product_id: PRODUCT, billing_cycle: { interval: "year", frequency: 1 } } },
      ],
    });
    expect(mapPaddleSubscription(yearly, now, config)).toMatchObject({ plan: "pro_yearly" });
    const cancelAtEnd = paddleSub(userId, {
      scheduled_change: { action: "cancel", effective_at: sub.current_billing_period.ends_at },
    });
    expect(mapPaddleSubscription(cancelAtEnd, now, config)).toMatchObject({
      status: "canceled",
      endsAt: new Date(sub.current_billing_period.ends_at),
    });
  });

  it("keeps Pro through a failed renewal for at most the grace period", () => {
    // The period moved on to the unpaid one: due at its start.
    const moved = paddleSub(userId, {
      status: "past_due",
      current_billing_period: { starts_at: iso(at(-2 * DAY)), ends_at: iso(at(363 * DAY)) },
    });
    const a = mapPaddleSubscription(moved, now, config) as { endsAt: Date };
    expect(a.endsAt).toEqual(
      new Date(new Date(moved.current_billing_period.starts_at).getTime() + PAST_DUE_GRACE_MS),
    );
    // The period is still the last paid one: due when it ended.
    const stale = paddleSub(userId, {
      status: "past_due",
      current_billing_period: { starts_at: iso(at(-32 * DAY)), ends_at: iso(at(-2 * DAY)) },
    });
    expect((mapPaddleSubscription(stale, now, config) as { endsAt: Date }).endsAt).toEqual(
      new Date(new Date(stale.current_billing_period.ends_at).getTime() + PAST_DUE_GRACE_MS),
    );
  });

  it("ends Pro when canceled or paused, and revokes a subscription canceled before it began", () => {
    const canceledAt = at(-DAY / 2);
    expect(
      mapPaddleSubscription(
        paddleSub(userId, {
          status: "canceled",
          canceled_at: iso(canceledAt),
          current_billing_period: null,
        }),
        now,
        config,
      ),
    ).toMatchObject({ status: "canceled", endsAt: canceledAt });
    expect(
      mapPaddleSubscription(
        paddleSub(userId, {
          status: "paused",
          paused_at: iso(canceledAt),
          current_billing_period: null,
        }),
        now,
        config,
      ),
    ).toMatchObject({ status: "canceled", endsAt: canceledAt });
    expect(
      mapPaddleSubscription(
        paddleSub(userId, {
          status: "canceled",
          canceled_at: iso(at(-2 * DAY)),
          current_billing_period: null,
        }),
        now,
        config,
      ),
    ).toMatchObject({ status: "revoked" });
  });

  it("skips subscriptions without an account, for another product, or on another cycle", () => {
    expect(mapPaddleSubscription(paddleSub(userId, { custom_data: null }), now, config)).toEqual({
      skip: "no account in custom_data",
    });
    expect(mapPaddleSubscription(paddleSub("not-an-id"), now, config)).toHaveProperty("skip");
    expect(mapPaddleSubscription(paddleSub(userId), now, { productId: pid("pro", 9) })).toEqual({
      skip: "not the Pro product",
    });
    const weekly = paddleSub(userId, {
      items: [
        { price: { product_id: PRODUCT, billing_cycle: { interval: "week", frequency: 1 } } },
      ],
    });
    expect(mapPaddleSubscription(weekly, now, config)).toEqual({
      skip: "unsupported billing cycle",
    });
    expect(mapPaddleSubscription(paddleSub(userId, { id: "sub_1" }), now, config)).toEqual({
      skip: "bad id",
    });
  });
});

const ORIGIN = "http://localhost:3000";
const noParams = { params: Promise.resolve({}) } as never;
function req(path: string, init: RequestInit & { json?: unknown } = {}) {
  const headers = new Headers(init.headers);
  headers.set("host", "localhost:3000");
  if (init.method && init.method !== "GET") headers.set("origin", ORIGIN);
  let body = init.body;
  if (init.json !== undefined) {
    headers.set("content-type", "application/json");
    body = JSON.stringify(init.json);
  }
  return new Request(ORIGIN + path, { ...init, headers, body });
}

let db: Awaited<ReturnType<typeof startReplSet>>;
const saved: Record<string, string | undefined> = {};
beforeAll(async () => {
  db = await startReplSet("drawtogether_paddle_test");
  for (const [k, v] of Object.entries(ENV)) {
    saved[k] = process.env[k];
    process.env[k] = v;
  }
}, 120_000);
afterAll(async () => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  await db?.stop();
});
beforeEach(async () => {
  await db.reset();
  vi.restoreAllMocks();
  vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected provider call in test"));
  billingLimiter.reset();
  currentUser.value = null;
});

let eventCount = 0;
/** Posts a signed Paddle notification to the webhook route. */
async function deliver(type: string, data: unknown, occurredAt = new Date(), secret = SECRET) {
  const raw = JSON.stringify({
    event_id: pid("evt", ++eventCount),
    event_type: type,
    occurred_at: occurredAt.toISOString(),
    notification_id: pid("ntf", eventCount),
    data,
  });
  const ts = Math.floor(Date.now() / 1000);
  const h1 = createHmac("sha256", secret).update(`${ts}:${raw}`).digest("hex");
  return webhook.POST(
    new Request(`${ORIGIN}/api/billing/paddle/webhook`, {
      method: "POST",
      headers: { "content-type": "application/json", "paddle-signature": `ts=${ts};h1=${h1}` },
      body: raw,
    }),
  );
}
const billingOf = async (id: string) =>
  (await User.findById(id).select({ billing: 1 }).lean())?.billing;

describe("POST /api/billing/paddle/webhook", () => {
  it("refuses an unreserved new subscription without granting Pro or creating a row", async () => {
    const ada = await makeUser("Ada");
    expect((await deliver("subscription.created", paddleSub(ada))).status).toBe(503);
    expect(await Subscription.countDocuments({})).toBe(0);
    expect((await billingOf(ada))?.plan ?? "free").toBe("free");
    expect((await User.findById(ada).lean())?.billingCheckout).toBeNull();
  });

  it("keeps the server reservation intact when a new subscription has an unapproved price", async () => {
    const ada = await makeSubscriber("Ada");
    const sub = paddleSub(ada);
    sub.items[0].price.id = pid("pri", 9);
    expect((await deliver("subscription.created", sub)).status).toBe(503);
    expect(await Subscription.countDocuments({})).toBe(0);
    expect((await User.findById(ada).lean())?.billingCheckout?.token).toBe(CHECKOUT_FIXTURE);
  });

  it("rolls back both the grant and subscription if reservation consumption fails, then retries safely", async () => {
    const ada = await makeSubscriber("Ada");
    const original = User.updateOne.bind(User);
    const fail = vi.spyOn(User, "updateOne").mockImplementation((filter, update, options) => {
      if (!Array.isArray(update) && update?.$set?.billingCheckout === null && options?.session)
        throw new Error("synthetic reservation-consumption failure");
      return original(filter, update, options);
    });
    try {
      expect((await deliver("subscription.created", paddleSub(ada))).status).toBe(500);
    } finally {
      fail.mockRestore();
    }
    expect(await Subscription.countDocuments({})).toBe(0);
    expect((await billingOf(ada))?.plan ?? "free").toBe("free");
    expect((await User.findById(ada).lean())?.billingCheckout?.token).toBe(CHECKOUT_FIXTURE);
    expect((await deliver("subscription.created", paddleSub(ada))).status).toBe(200);
    expect(await Subscription.countDocuments({})).toBe(1);
    expect((await User.findById(ada).lean())?.billingCheckout).toBeNull();
  });

  it("lets only one concurrent new subscription consume a single purchase intent", async () => {
    const ada = await makeSubscriber("Ada");
    const results = await Promise.all([
      deliver("subscription.created", paddleSub(ada)),
      deliver("subscription.created", paddleSub(ada, { id: pid("sub", 2) })),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual([200, 503]);
    expect(await Subscription.countDocuments({ userId: ada })).toBe(1);
    expect((await User.findById(ada).lean())?.billingCheckout).toBeNull();
  });

  it("gives Pro on a new subscription, keeps it on renewal, and ends it as canceled", async () => {
    const ada = await makeSubscriber("Ada");
    const sub = paddleSub(ada);
    expect((await deliver("subscription.created", sub)).status).toBe(200);
    expect((await User.findById(ada).lean())?.billingCheckout).toBeNull();
    expect(await billingOf(ada)).toEqual({
      plan: "pro_monthly",
      proUntil: new Date(sub.current_billing_period.ends_at),
    });

    // Delivered twice: nothing changes.
    expect((await deliver("subscription.created", sub)).status).toBe(200);
    expect(await Subscription.countDocuments({ provider: "paddle" })).toBe(1);

    // Canceled from the portal: Pro stays until the period ends, then it won't renew.
    const end = sub.current_billing_period.ends_at;
    await deliver(
      "subscription.updated",
      paddleSub(ada, { scheduled_change: { action: "cancel", effective_at: end } }),
    );
    expect(await Subscription.findOne({ provider: "paddle" }).lean()).toMatchObject({
      status: "canceled",
      endsAt: new Date(end),
    });
    expect(await billingOf(ada)).toEqual({ plan: "pro_monthly", proUntil: new Date(end) });
  });

  it("never lets an older event overwrite a newer one", async () => {
    const ada = await makeSubscriber("Ada");
    const canceledAt = at(-DAY / 2);
    await deliver(
      "subscription.canceled",
      paddleSub(ada, {
        status: "canceled",
        canceled_at: iso(canceledAt),
        current_billing_period: null,
      }),
      at(-DAY / 2),
    );
    // The creation, delivered late.
    await deliver("subscription.created", paddleSub(ada), at(-DAY));
    expect(await Subscription.findOne({ provider: "paddle" }).lean()).toMatchObject({
      status: "canceled",
      endsAt: canceledAt,
    });
    expect(await billingOf(ada)).toEqual({ plan: "free", proUntil: null });
  });

  it("revokes Pro on an approved full refund or chargeback, and keeps it revoked", async () => {
    const ada = await makeSubscriber("Ada");
    await deliver("subscription.created", paddleSub(ada), at(-DAY));
    const refund = {
      id: pid("adj", 1),
      action: "refund",
      type: "full",
      status: "pending_approval",
      transaction_id: pid("txn", 1),
      subscription_id: pid("sub", 1),
    };
    // Waiting for approval, or partial: Pro stays.
    await deliver("adjustment.created", refund);
    await deliver("adjustment.created", { ...refund, status: "approved", type: "partial" });
    expect((await billingOf(ada))?.plan).toBe("pro_monthly");

    fakePaddle({ [`/subscriptions/${pid("sub", 1)}`]: { id: pid("sub", 1), status: "canceled" } });
    expect((await deliver("adjustment.updated", { ...refund, status: "approved" })).status).toBe(
      200,
    );
    expect(await billingOf(ada)).toEqual({ plan: "free", proUntil: null });

    // A later report about the same subscription can't give it back.
    await deliver("subscription.updated", paddleSub(ada));
    expect(await billingOf(ada)).toEqual({ plan: "free", proUntil: null });
    expect(await Subscription.findOne({ provider: "paddle" }).lean()).toMatchObject({
      status: "revoked",
    });
  });

  it("asks Paddle to retry a refund that arrives before its subscription", async () => {
    const res = await deliver("adjustment.updated", {
      action: "chargeback",
      status: "approved",
      subscription_id: pid("sub", 7),
    });
    expect(res.status).toBe(503);
  });

  it("answers 200 for unused events, and cancels late purchases for missing accounts", async () => {
    const ada = await makeSubscriber("Ada");
    fakePaddle({ [`/subscriptions/${pid("sub", 1)}`]: { id: pid("sub", 1), status: "canceled" } });
    expect(
      (await deliver("subscription.created", paddleSub(ada, { custom_data: {} }))).status,
    ).toBe(200);
    expect((await deliver("transaction.completed", { id: pid("txn", 1) })).status).toBe(200);
    expect(
      (await deliver("subscription.created", paddleSub(new Types.ObjectId().toString()))).status,
    ).toBe(200);
    expect(await Subscription.countDocuments({})).toBe(0);
    expect((await billingOf(ada))?.plan ?? "free").toBe("free");
  });

  it("refuses a bad signature and answers 503 when Paddle isn't set up", async () => {
    const ada = await makeSubscriber("Ada");
    const res = await deliver("subscription.created", paddleSub(ada), new Date(), "x".repeat(24));
    expect(res.status).toBe(401);
    expect(await Subscription.countDocuments({})).toBe(0);

    const secret = process.env.PADDLE_WEBHOOK_SECRET;
    delete process.env.PADDLE_WEBHOOK_SECRET;
    try {
      expect((await deliver("subscription.created", paddleSub(ada))).status).toBe(503);
    } finally {
      process.env.PADDLE_WEBHOOK_SECRET = secret;
    }
    expect(await Subscription.countDocuments({})).toBe(0);
  });
});

/** Fakes Paddle's API: answers by path, records each call. */
function fakePaddle(routes: Record<string, unknown>) {
  const calls: { url: string; method: string; body: unknown; auth: string | null }[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    calls.push({
      url,
      method: init?.method ?? "GET",
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      auth: new Headers(init?.headers).get("authorization"),
    });
    const path = new URL(url).pathname;
    if (!(path in routes)) return new Response("{}", { status: 404 });
    return Response.json({ data: routes[path] }, { status: 200 });
  });
  return calls;
}

async function signIn(name: string): Promise<string> {
  const id = await makeUser(name);
  currentUser.value = {
    id,
    name,
    email: `${name.toLowerCase()}@example.com`,
    image: null,
    username: null,
  };
  return id;
}

describe("POST /api/billing/checkout", () => {
  const buy = (interval: unknown) =>
    checkout.POST(req("/api/billing/checkout", { method: "POST", json: { interval } }), noParams);

  it("creates a sandbox transaction for the chosen price, with the account in custom data", async () => {
    const ada = await signIn("Ada");
    const calls = fakePaddle({ "/transactions": { id: pid("txn", 5), status: "draft" } });
    const res = await buy("year");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ transactionId: pid("txn", 5) });
    expect(calls).toEqual([
      {
        url: "https://sandbox-api.paddle.com/transactions",
        method: "POST",
        body: {
          items: [{ price_id: pid("pri", 2), quantity: 1 }],
          custom_data: { userId: ada, checkoutId: expect.any(String) },
        },
        auth: `Bearer ${ENV.PADDLE_API_KEY}`,
      },
    ]);
    expect((await buy("week")).status).toBe(400);
  });

  it("refuses a second purchase while a Paddle subscription gives Pro, and signed-out visitors", async () => {
    const ada = await signIn("Ada");
    await recordSubscription({
      userId: new Types.ObjectId(ada),
      plan: "pro_monthly",
      status: "active",
      source: "provider",
      provider: "paddle",
      externalId: pid("sub", 1),
      startsAt: at(-DAY),
      endsAt: at(29 * DAY),
    });
    const calls = fakePaddle({});
    expect((await buy("month")).status).toBe(409);
    expect(calls).toHaveLength(0);
    currentUser.value = null;
    expect((await buy("month")).status).toBe(401);
  });

  it("answers 502 when Paddle fails", async () => {
    await signIn("Ada");
    fakePaddle({});
    const res = await buy("month");
    expect(res.status).toBe(502);
    expect(JSON.stringify(await res.json())).not.toContain("apikey");
  });
});

describe("POST /api/billing/portal", () => {
  const open = () => portal.POST(req("/api/billing/portal", { method: "POST" }), noParams);

  it("returns a fresh portal link for the subscription that gives Pro", async () => {
    const ada = await signIn("Ada");
    await recordSubscription({
      userId: new Types.ObjectId(ada),
      plan: "pro_monthly",
      status: "canceled",
      source: "provider",
      provider: "paddle",
      externalId: pid("sub", 3),
      startsAt: at(-DAY),
      endsAt: at(29 * DAY),
    });
    const link = "https://sandbox-customer-portal.paddle.com/cpl_01?action=overview&token=t";
    const calls = fakePaddle({
      [`/subscriptions/${pid("sub", 3)}`]: { id: pid("sub", 3), customer_id: pid("ctm", 4) },
      [`/customers/${pid("ctm", 4)}/portal-sessions`]: { urls: { general: { overview: link } } },
    });
    const res = await open();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ url: link });
    expect(calls[1]).toMatchObject({
      method: "POST",
      body: { subscription_ids: [pid("sub", 3)] },
    });
  });

  it("answers 404 without a Paddle subscription, and 502 for a link off paddle.com", async () => {
    const ada = await signIn("Ada");
    fakePaddle({});
    expect((await open()).status).toBe(404);
    await recordSubscription({
      userId: new Types.ObjectId(ada),
      plan: "pro_monthly",
      status: "active",
      source: "provider",
      provider: "paddle",
      externalId: pid("sub", 3),
      startsAt: at(-DAY),
      endsAt: at(29 * DAY),
    });
    vi.restoreAllMocks();
    fakePaddle({
      [`/subscriptions/${pid("sub", 3)}`]: { customer_id: pid("ctm", 4) },
      [`/customers/${pid("ctm", 4)}/portal-sessions`]: {
        urls: { general: { overview: "https://evil.example/paddle.com" } },
      },
    });
    expect((await open()).status).toBe(502);
  });
});

describe("durable purchase and cancellation lifecycle", () => {
  const buy = () =>
    checkout.POST(
      req("/api/billing/checkout", { method: "POST", json: { interval: "month" } }),
      noParams,
    );
  const subPath = `/subscriptions/${pid("sub", 1)}`;
  const refund = {
    action: "refund",
    type: "full",
    status: "approved",
    subscription_id: pid("sub", 1),
  };

  it("serializes concurrent checkout requests and reuses the single provider transaction", async () => {
    await signIn("Ada");
    let release!: () => void;
    let entered!: () => void;
    const started = new Promise<void>((r) => {
      entered = r;
    });
    const held = new Promise<void>((r) => {
      release = r;
    });
    let creates = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      if (init?.method === "POST") {
        creates++;
        entered();
        await held;
      }
      return Response.json({ data: { id: pid("txn", 8), status: "draft" } });
    });
    const first = buy();
    await started;
    try {
      expect((await buy()).status).toBe(409);
    } finally {
      release();
    }
    expect((await first).status).toBe(200);
    expect((await buy()).status).toBe(200);
    expect(creates).toBe(1);
  });

  it("does not replace an ambiguous create; a signed transaction event recovers its id", async () => {
    const ada = await signIn("Ada");
    const calls = fakePaddle({});
    expect((await buy()).status).toBe(502);
    expect((await buy()).status).toBe(409);
    expect(calls).toHaveLength(1);
    const user = await User.findById(ada).lean();
    const token = user!.billingCheckout!.token;
    await deliver("transaction.created", {
      id: pid("txn", 8),
      custom_data: { userId: ada, checkoutId: token },
    });
    const recovered = fakePaddle({
      [`/transactions/${pid("txn", 8)}`]: { id: pid("txn", 8), status: "draft" },
    });
    expect((await buy()).status).toBe(200);
    expect(recovered.map((c) => c.method)).toEqual(["GET"]);
  });

  it("does not release a new reservation for an unrelated signed transaction event", async () => {
    const ada = await signIn("Ada");
    fakePaddle({});
    await buy();
    await deliver("transaction.created", {
      id: pid("txn", 8),
      custom_data: { userId: ada, checkoutId: "old-intent" },
    });
    expect((await User.findById(ada).lean())!.billingCheckout!.transactionId).toBeNull();
  });

  it("durably revokes on refund before provider failure, then maintenance confirms cancellation", async () => {
    const ada = await makeSubscriber("Ada");
    await deliver("subscription.created", paddleSub(ada));
    const calls = fakePaddle({ [subPath]: { id: pid("sub", 1), status: "active" } });
    expect((await deliver("adjustment.updated", refund)).status).toBe(500);
    expect(await billingOf(ada)).toEqual({ plan: "free", proUntil: null });
    expect(await Subscription.findOne({ provider: "paddle" }).lean()).toMatchObject({
      status: "revoked",
      providerCancellationPending: true,
      providerCanceledAt: null,
    });
    expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/cancel"))).toBe(true);
    const retried = fakePaddle({
      [subPath]: { id: pid("sub", 1), status: "active" },
      [`${subPath}/cancel`]: { id: pid("sub", 1), status: "canceled" },
    });
    const maintained = await runMaintenance({ budgetMs: 60_000, batch: 1 });
    expect(maintained.ran).toBe(true);
    expect(maintained.errors).toBe(0);
    expect(retried.find((c) => c.method === "POST")?.body).toEqual({
      effective_from: "immediately",
    });
    expect(await Subscription.findOne({ provider: "paddle" }).lean()).toMatchObject({
      status: "revoked",
      providerCancellationPending: false,
      providerCanceledAt: expect.any(Date),
    });
    fakePaddle({ [subPath]: { id: pid("sub", 1), status: "canceled" } });
    expect((await deliver("adjustment.updated", refund)).status).toBe(200);
    expect(await retryPaddleCancellations(Date.now() + 60_000, 1)).toBe(0);
  });

  it("preserves artwork and login on failed cancellation, fences purchases and permits deletion retry", async () => {
    const ada = await signIn("Ada");
    await reservePurchase(ada);
    await deliver("subscription.created", paddleSub(ada));
    const project = await Project.create({
      ownerId: new Types.ObjectId(ada),
      name: "Keep",
      canvasWidth: 1000,
      canvasHeight: 800,
    });
    fakePaddle({ [subPath]: { id: pid("sub", 1), status: "active" } });
    await expect(deleteAccount(ada)).rejects.toMatchObject({ status: 502 });
    expect(await Project.exists({ _id: project._id })).toBeTruthy();
    expect(await User.exists({ _id: ada })).toBeTruthy();
    expect((await buy()).status).toBe(409);
    fakePaddle({ [subPath]: { id: pid("sub", 1), status: "canceled" } });
    await deleteAccount(ada);
    expect(await User.exists({ _id: ada })).toBeNull();
    expect(await Project.exists({ _id: project._id })).toBeNull();
    // Financial evidence stays; it is not a continuing-renewal record.
    expect(await Subscription.findOne({ userId: ada }).lean()).toMatchObject({
      providerCanceledAt: expect.any(Date),
    });
  });

  it("cancels an abandoned checkout before deleting the account", async () => {
    const ada = await signIn("Ada");
    fakePaddle({ "/transactions": { id: pid("txn", 8), status: "draft" } });
    await buy();
    const calls = fakePaddle({
      [`/transactions/${pid("txn", 8)}`]: { id: pid("txn", 8), status: "canceled" },
    });
    await deleteAccount(ada);
    expect(calls[0]?.method).toBe("GET");
    expect(await User.exists({ _id: ada })).toBeNull();
  });

  it("blocks deletion before any artwork changes while checkout creation is unassessable", async () => {
    const ada = await signIn("Ada");
    fakePaddle({});
    await buy();
    const project = await Project.create({
      ownerId: new Types.ObjectId(ada),
      name: "Keep",
      canvasWidth: 1000,
      canvasHeight: 800,
    });
    await expect(deleteAccount(ada)).rejects.toMatchObject({ status: 409 });
    expect(await Project.exists({ _id: project._id })).toBeTruthy();
  });

  it("keeps provider management accessible after local revocation or expiry", async () => {
    const ada = await signIn("Ada");
    await reservePurchase(ada);
    await deliver("subscription.created", paddleSub(ada));
    await Subscription.updateOne({ userId: ada }, { $set: { status: "revoked", endsAt: at(-1) } });
    fakePaddle({
      [subPath]: { id: pid("sub", 1), customer_id: pid("ctm", 4) },
      [`/customers/${pid("ctm", 4)}/portal-sessions`]: {
        urls: { general: { overview: "https://sandbox-customer-portal.paddle.com/example" } },
      },
    });
    expect(
      (await portal.POST(req("/api/billing/portal", { method: "POST" }), noParams)).status,
    ).toBe(200);
    expect((await buy()).status).toBe(409);
  });
  it("turns late subscriptions during deletion into cancellation work, never new Pro", async () => {
    const ada = await makeUser("Ada");
    await User.updateOne({ _id: ada }, { $set: { billingDeletionRequested: true } });
    fakePaddle({ [subPath]: { id: pid("sub", 1), status: "active" } });
    expect((await deliver("subscription.created", paddleSub(ada))).status).toBe(500);
    expect((await billingOf(ada))?.plan).toBe("free");
    expect(await Subscription.findOne({ userId: ada }).lean()).toMatchObject({
      status: "revoked",
      providerCancellationPending: true,
    });
    fakePaddle({ [subPath]: { id: pid("sub", 1), status: "canceled" } });
    expect((await deliver("subscription.updated", paddleSub(ada))).status).toBe(200);
    expect(await Subscription.findOne({ userId: ada }).lean()).toMatchObject({
      status: "revoked",
      providerCanceledAt: expect.any(Date),
      providerCancellationPending: false,
    });
  });

  it("cancels a still-unpaid transaction before deleting, and blocks paid-but-unsettled checkouts", async () => {
    const ada = await signIn("Ada");
    fakePaddle({ "/transactions": { id: pid("txn", 8), status: "draft" } });
    await buy();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) =>
      Response.json({
        data: {
          id: pid("txn", 8),
          status: init?.method === "PATCH" ? "canceled" : "paid",
        },
      }),
    );
    await expect(deleteAccount(ada)).rejects.toMatchObject({ status: 409 });
    expect(await User.exists({ _id: ada })).toBeTruthy();
    const methods: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      methods.push(init?.method ?? "GET");
      return Response.json({
        data: { id: pid("txn", 8), status: init?.method === "PATCH" ? "canceled" : "draft" },
      });
    });
    await deleteAccount(ada);
    expect(methods).toEqual(["GET", "PATCH"]);
    expect(await User.exists({ _id: ada })).toBeNull();
  });

  it("does not accept a scheduled cancellation as terminal provider cancellation", async () => {
    const ada = await signIn("Ada");
    await reservePurchase(ada);
    await deliver(
      "subscription.created",
      paddleSub(ada, { scheduled_change: { action: "cancel", effective_at: iso(at(DAY)) } }),
    );
    expect((await Subscription.findOne({ userId: ada }).lean())!.status).toBe("canceled");
    fakePaddle({
      [subPath]: { id: pid("sub", 1), status: "active" },
      [`${subPath}/cancel`]: { id: pid("sub", 1), status: "active" },
    });
    await expect(deleteAccount(ada)).rejects.toMatchObject({ status: 502 });
    expect(await User.exists({ _id: ada })).toBeTruthy();
    expect((await Subscription.findOne({ userId: ada }).lean())!.providerCanceledAt).toBeNull();
  });
  it("acknowledges a refund on retained financial records after account deletion", async () => {
    const ada = await signIn("Ada");
    await reservePurchase(ada);
    await deliver("subscription.created", paddleSub(ada));
    fakePaddle({ [subPath]: { id: pid("sub", 1), status: "canceled" } });
    await deleteAccount(ada);
    expect((await deliver("adjustment.updated", refund)).status).toBe(200);
    expect(await Subscription.findOne({ userId: ada }).lean()).toMatchObject({
      status: "revoked",
      providerCancellationPending: false,
    });
  });
  it("fails closed for malformed cancellation evidence", async () => {
    const ada = await signIn("Ada");
    await reservePurchase(ada);
    await deliver("subscription.created", paddleSub(ada));
    await Subscription.collection.updateOne(
      { userId: new Types.ObjectId(ada) },
      { $set: { providerCanceledAt: "not-a-date" } },
    );
    fakePaddle({ [subPath]: { id: pid("sub", 1), status: "active" } });
    expect((await buy()).status).toBe(409);
    expect((await deliver("adjustment.updated", refund)).status).toBe(500);
    expect(await Subscription.findOne({ userId: ada }).lean()).toMatchObject({
      status: "revoked",
      providerCancellationPending: true,
    });
    await expect(deleteAccount(ada)).rejects.toMatchObject({ status: 502 });
    expect(await User.exists({ _id: ada })).toBeTruthy();
  });
  it("confirms the old checkout is canceled before allowing a different price", async () => {
    await signIn("Ada");
    let creates = 0;
    const calls: { method: string; body: unknown }[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      const method = init?.method ?? "GET";
      calls.push({ method, body: init?.body ? JSON.parse(String(init.body)) : null });
      if (method === "POST")
        return Response.json({ data: { id: pid("txn", ++creates), status: "draft" } });
      return Response.json({
        data: { id: pid("txn", 1), status: method === "PATCH" ? "canceled" : "draft" },
      });
    });
    expect((await buy()).status).toBe(200);
    const year = () =>
      checkout.POST(
        req("/api/billing/checkout", { method: "POST", json: { interval: "year" } }),
        noParams,
      );
    expect((await year()).status).toBe(409);
    expect(creates).toBe(1);
    expect(calls.map((c) => c.method)).toEqual(["POST", "GET", "PATCH"]);
    expect(calls[2].body).toEqual({ status: "canceled" });
    expect((await year()).status).toBe(200);
    expect(creates).toBe(2);
    expect(calls[3].body).toMatchObject({ items: [{ price_id: pid("pri", 2) }] });
  });
});
