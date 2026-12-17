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

const DAY = 24 * 60 * 60 * 1000;
const at = (ms: number) => new Date(Date.now() + ms);
const iso = (d: Date) => d.toISOString();

/** A Paddle subscription entity with the fields the app reads. */
function paddleSub(userId: string, over: Record<string, unknown> = {}) {
  return {
    id: pid("sub", 1),
    status: "active",
    custom_data: { userId },
    started_at: iso(at(-DAY)),
    current_billing_period: { starts_at: iso(at(-DAY)), ends_at: iso(at(29 * DAY)) },
    billing_cycle: { interval: "month", frequency: 1 },
    scheduled_change: null,
    items: [
      {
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
  it("gives Pro on a new subscription, keeps it on renewal, and ends it as canceled", async () => {
    const ada = await makeUser("Ada");
    const sub = paddleSub(ada);
    expect((await deliver("subscription.created", sub)).status).toBe(200);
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
    const ada = await makeUser("Ada");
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
    const ada = await makeUser("Ada");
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

  it("answers 200 and changes nothing for events it doesn't use", async () => {
    const ada = await makeUser("Ada");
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
    const ada = await makeUser("Ada");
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
        body: { items: [{ price_id: pid("pri", 2), quantity: 1 }], custom_data: { userId: ada } },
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
