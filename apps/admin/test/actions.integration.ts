import { MongoMemoryReplSet } from "mongodb-memory-server";
import { Types } from "mongoose";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { connectAdminDB } from "../lib/db/connect";
import { executeUserCommand } from "../lib/admin/mutations";
import { AdminAudit } from "../models/AdminAudit";
import { User } from "@/models/User";
import { Session } from "@/models/Session";
import { Subscription } from "@/models/Subscription";
import { Project } from "@/models/Project";
import { AdminPaymentOperation } from "../models/AdminPaymentOperation";
import { Room } from "@/models/Room";
import { createAdminSessionToken } from "../lib/auth/session-policy";
const actor = new Types.ObjectId("a".repeat(24)),
  target = new Types.ObjectId("b".repeat(24));
let rs: MongoMemoryReplSet;
let m: Awaited<ReturnType<typeof connectAdminDB>>;
let token: string;
let version: string;
beforeAll(async () => {
  rs = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: "wiredTiger" } });
  process.env.MONGODB_URI = rs.getUri();
  process.env.MONGODB_DB = "isolated_admin_actions";
  process.env.ADMIN_USER_IDS = String(actor);
  m = await connectAdminDB();
  await User.createCollection();
  await User.syncIndexes();
  await Session.createCollection();
  await Session.syncIndexes();
  await Room.createCollection();
  await AdminAudit.createCollection();
  await Subscription.createCollection();
  await Project.createCollection();
  await AdminPaymentOperation.createCollection();
});
afterAll(async () => {
  vi.restoreAllMocks();
  await m?.disconnect();
  await rs?.stop();
});
beforeEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete process.env.ADMIN_PADDLE_WRITES_ENABLED;
  delete process.env.ADMIN_PADDLE_WRITE_API_KEY;
  await Promise.all([
    User.deleteMany({}),
    Session.deleteMany({}),
    Room.deleteMany({}),
    AdminAudit.deleteMany({}),
    Subscription.deleteMany({}),
    Project.deleteMany({}),
    AdminPaymentOperation.deleteMany({}),
  ]);
  await User.create([
    { _id: actor, email: "admin@fixture.invalid" },
    { _id: target, email: "artist@fixture.invalid", username: "artist_before", name: "Before" },
  ]);
  token = createAdminSessionToken();
  await Session.create({
    userId: actor,
    sessionToken: token,
    expires: new Date(Date.now() + 3600000),
  });
  const row = await User.findById(target).lean();
  version = row!.updatedAt.toISOString();
});
function command(action = "profile.update", operationId = crypto.randomUUID()) {
  return {
    action,
    operationId,
    targetId: String(target),
    confirmation: String(target),
    expectedUpdatedAt: version,
    reason: "Verified fixture profile correction",
    ...(action === "profile.update" ? { name: "After", username: "artist_after" } : {}),
  };
}
describe("real isolated MongoDB admin command transactions", () => {
  it("updates profile and live room names with one durable audit; ended signatures stay intact", async () => {
    await Room.collection.insertMany(
      ["lobby", "ended"].map((status) => ({
        name: "Fixture",
        hostId: target,
        mode: "shared",
        status,
        participants: [{ userId: target, name: "artist_before" }],
        rev: 0,
        expiresAt: new Date(Date.now() + 60000),
      })),
    );
    const input = command();
    await executeUserCommand(String(actor), token, input);
    expect((await User.findById(target).lean())?.username).toBe("artist_after");
    expect((await Room.findOne({ status: "lobby" }).lean())?.participants[0].name).toBe(
      "artist_after",
    );
    expect((await Room.findOne({ status: "ended" }).lean())?.participants[0].name).toBe(
      "artist_before",
    );
    expect(await AdminAudit.countDocuments()).toBe(1);
    expect(JSON.stringify(await AdminAudit.findById(input.operationId).lean())).not.toContain(
      token,
    );
  });
  it("rolls back profile and room names if audit insertion fails", async () => {
    await Room.collection.insertOne({
      status: "lobby",
      participants: [{ userId: target, name: "artist_before" }],
      rev: 0,
    });
    vi.spyOn(AdminAudit, "create").mockRejectedValueOnce(new Error("synthetic audit failure"));
    await expect(executeUserCommand(String(actor), token, command())).rejects.toThrow(
      "synthetic audit failure",
    );
    expect((await User.findById(target).lean())?.username).toBe("artist_before");
    expect((await Room.findOne({}).lean())?.participants[0].name).toBe("artist_before");
    expect(await AdminAudit.countDocuments()).toBe(0);
  });
  it("returns one committed result for concurrent retries of the same operation", async () => {
    const input = command();
    const results = await Promise.all([
      executeUserCommand(String(actor), token, input),
      executeUserCommand(String(actor), token, input),
    ]);
    expect(results[0]).toEqual(results[1]);
    expect(await AdminAudit.countDocuments()).toBe(1);
    await expect(
      executeUserCommand(String(actor), token, {
        ...input,
        reason: "Different reason for same operation",
      }),
    ).rejects.toMatchObject({ status: 409 });
  });
  it("refuses stale record versions, old admin sessions and ordinary public sessions", async () => {
    await expect(
      executeUserCommand(String(actor), "public-session", command()),
    ).rejects.toMatchObject({ status: 403 });
    await expect(
      executeUserCommand(String(actor), token, {
        ...command(),
        expectedUpdatedAt: new Date(0).toISOString(),
      }),
    ).rejects.toMatchObject({ status: 409 });
    await Session.collection.updateOne(
      { sessionToken: token },
      { $set: { createdAt: new Date(Date.now() - 16 * 60000) } },
    );
    await expect(executeUserCommand(String(actor), token, command())).rejects.toMatchObject({
      code: "REAUTHENTICATE",
    });
    expect(await AdminAudit.countDocuments()).toBe(0);
  });
  it("revokes only the chosen user's existing sessions and idempotently audits the count", async () => {
    await Session.create([
      { userId: target, sessionToken: "target-one", expires: new Date(Date.now() + 60000) },
      { userId: target, sessionToken: "target-two", expires: new Date(Date.now() + 60000) },
    ]);
    const input = command("sessions.revoke");
    const result = await executeUserCommand(String(actor), token, input);
    expect(result.revokedSessions).toBe(2);
    expect(await Session.countDocuments({ userId: target })).toBe(0);
    expect(await Session.countDocuments({ userId: actor })).toBe(1);
    expect(await executeUserCommand(String(actor), token, input)).toEqual(result);
    expect(await AdminAudit.countDocuments()).toBe(1);
  });
});

describe("privileged lifecycle and entitlement commands", () => {
  it("grants one expiring manual period on replay, then revokes only that grant", async () => {
    const input = {
      ...command("pro.grant"),
      endsAt: new Date(Date.now() + 86400000).toISOString(),
    };
    const result = await executeUserCommand(String(actor), token, input);
    expect(await executeUserCommand(String(actor), token, input)).toEqual(result);
    expect(await Subscription.countDocuments({ source: "manual" })).toBe(1);
    const user = await User.findById(target).lean();
    expect(user?.billing?.plan).toBe("pro_monthly");
    expect(user?.billing?.proUntil?.toISOString()).toBe(input.endsAt);
    await executeUserCommand(String(actor), token, {
      ...command("pro.revoke"),
      expectedUpdatedAt: user!.updatedAt.toISOString(),
      subscriptionId: result.subscriptionId,
    });
    expect((await User.findById(target).lean())?.billing?.plan).toBe("free");
    expect((await Subscription.findById(result.subscriptionId).lean())?.status).toBe("revoked");
  });
  it("rolls back entitlement and grant when audit fails; rejects past grants and provider revocation", async () => {
    const before = (await User.findById(target).lean())?.billing;
    const grant = {
      ...command("pro.grant"),
      endsAt: new Date(Date.now() + 86400000).toISOString(),
    };
    vi.spyOn(AdminAudit, "create").mockRejectedValueOnce(new Error("audit unavailable"));
    await expect(executeUserCommand(String(actor), token, grant)).rejects.toThrow(
      "audit unavailable",
    );
    expect(await Subscription.countDocuments()).toBe(0);
    expect((await User.findById(target).lean())?.billing).toEqual(before);
    await expect(
      executeUserCommand(String(actor), token, {
        ...grant,
        operationId: crypto.randomUUID(),
        endsAt: new Date(0).toISOString(),
      }),
    ).rejects.toMatchObject({ status: 400 });
    const row = await Subscription.create({
      userId: target,
      source: "provider",
      provider: "paddle",
      externalId: "sub_" + "a".repeat(26),
      plan: "pro_monthly",
      status: "active",
      startsAt: new Date(),
      endsAt: new Date(Date.now() + 86400000),
    });
    await expect(
      executeUserCommand(String(actor), token, {
        ...command("pro.revoke"),
        subscriptionId: String(row._id),
      }),
    ).rejects.toMatchObject({ status: 400 });
    expect((await Subscription.findById(row._id).lean())?.status).toBe("active");
  });
  it("ends a relay atomically with viewer permissions; replay does not extend retention", async () => {
    const project = await Project.collection.insertOne({
      collaborators: [{ userId: actor, role: "editor" }],
    });
    const room = await Room.collection.insertOne({
      name: "Relay",
      mode: "relay",
      status: "live",
      rev: 4,
      hostId: target,
      expiresAt: new Date(Date.now() + 60000),
      participants: [{ userId: target, canvasId: project.insertedId }],
      updatedAt: new Date(),
    });
    const input = {
      ...command("room.end"),
      targetId: String(room.insertedId),
      confirmation: String(room.insertedId),
      expectedRev: 4,
    };
    await executeUserCommand(String(actor), token, input);
    const ended = await Room.findById(room.insertedId).lean();
    expect(ended?.status).toBe("ended");
    expect(ended?.rev).toBe(5);
    expect((await Project.findById(project.insertedId).lean())?.collaborators[0].role).toBe(
      "viewer",
    );
    await executeUserCommand(String(actor), token, input);
    expect((await Room.findById(room.insertedId).lean())?.expiresAt).toEqual(ended?.expiresAt);
  });
  it("rejects expired rooms, stale revisions and rolls permission changes back if audit fails", async () => {
    const project = await Project.collection.insertOne({
      collaborators: [{ userId: actor, role: "editor" }],
    });
    const room = await Room.collection.insertOne({
      mode: "relay",
      status: "live",
      rev: 1,
      expiresAt: new Date(Date.now() - 1),
      participants: [{ canvasId: project.insertedId }],
    });
    const input = {
      ...command("room.end"),
      targetId: String(room.insertedId),
      confirmation: String(room.insertedId),
      expectedRev: 1,
    };
    await expect(executeUserCommand(String(actor), token, input)).rejects.toMatchObject({
      status: 409,
    });
    await Room.collection.updateOne(
      { _id: room.insertedId },
      { $set: { expiresAt: new Date(Date.now() + 60000) } },
    );
    await expect(
      executeUserCommand(String(actor), token, { ...input, expectedRev: 0 }),
    ).rejects.toMatchObject({ status: 409 });
    vi.spyOn(AdminAudit, "create").mockRejectedValueOnce(new Error("audit unavailable"));
    await expect(executeUserCommand(String(actor), token, input)).rejects.toThrow();
    expect((await Room.findById(room.insertedId).lean())?.status).toBe("live");
    expect((await Project.findById(project.insertedId).lean())?.collaborators[0].role).toBe(
      "editor",
    );
  });
});

const subId = "sub_" + "a".repeat(26),
  txnId = "txn_" + "b".repeat(26),
  customerId = "ctm_" + "c".repeat(26);
async function financialFixture() {
  process.env.ADMIN_PADDLE_ENVIRONMENT = "sandbox";
  process.env.ADMIN_PADDLE_WRITE_API_KEY = "pdl_sdbx_apikey_fixture_only";
  process.env.ADMIN_PADDLE_WRITES_ENABLED = "true";
  await Subscription.create({
    userId: target,
    source: "provider",
    provider: "paddle",
    externalId: subId,
    plan: "pro_monthly",
    status: "active",
    startsAt: new Date(),
    endsAt: new Date(Date.now() + 86400000),
  });
}
function refundCommand() {
  return {
    ...command("paddle.refund"),
    subscriptionId: subId,
    transactionId: txnId,
    amount: "500",
    currency: "USD",
    financialConfirmation: `REFUND ${txnId} USD 500`,
  };
}
function providerMock(
  options: {
    lostResponse?: boolean;
    wrongTotal?: boolean;
    expired?: boolean;
    existingAdjustment?: boolean;
    wrongCustomer?: boolean;
    missingCapture?: boolean;
  } = {},
) {
  return vi.fn(async (url: string, init: RequestInit) => {
    expect(url.startsWith("https://sandbox-api.paddle.com/")).toBe(true);
    if (init.method === "POST" && options.lostResponse)
      throw new Error("response lost after provider accepted");
    const data = url.includes("/adjustments?")
      ? options.existingAdjustment
        ? [{ id: "adj_" + "e".repeat(26) }]
        : []
      : url.endsWith("/adjustments")
        ? {
            id: "adj_" + "d".repeat(26),
            transaction_id: txnId,
            action: "refund",
            status: "pending_approval",
          }
        : url.endsWith("/cancel")
          ? { id: subId, status: "active", scheduled_change: { action: "cancel" } }
          : url.includes("/transactions/")
            ? {
                id: txnId,
                subscription_id: subId,
                customer_id: options.wrongCustomer ? "ctm_" + "e".repeat(26) : customerId,
                status: "completed",
                payments: options.missingCapture
                  ? []
                  : [
                      {
                        status: "captured",
                        captured_at: new Date(
                          Date.now() - (options.expired ? 31 * 86400000 : 1000),
                        ).toISOString(),
                      },
                    ],
                details: { totals: { total: options.wrongTotal ? "600" : "500" } },
                currency_code: "USD",
              }
            : { id: subId, customer_id: customerId, status: "active" };
    return Response.json({ data });
  });
}
describe("durable financial intents with fake Paddle only", () => {
  it("requires separate enablement, ownership and typed monetary confirmation before intent or provider call", async () => {
    const fetch = providerMock();
    vi.stubGlobal("fetch", fetch);
    await expect(executeUserCommand(String(actor), token, refundCommand())).rejects.toMatchObject({
      code: "PAYMENTS_DISABLED",
    });
    await financialFixture();
    await expect(
      executeUserCommand(String(actor), token, {
        ...refundCommand(),
        financialConfirmation: "yes",
      }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      executeUserCommand(String(actor), token, {
        ...refundCommand(),
        subscriptionId: "sub_" + "e".repeat(26),
      }),
    ).rejects.toMatchObject({ status: 404 });
    expect(fetch).not.toHaveBeenCalled();
    expect(await AdminPaymentOperation.countDocuments()).toBe(0);
  });
  it("persists intent before sending, sends once on concurrent retries, and does not revoke access upon pending approval", async () => {
    await financialFixture();
    const fetch = providerMock();
    vi.stubGlobal("fetch", fetch);
    const input = refundCommand();
    await Promise.all([
      executeUserCommand(String(actor), token, input),
      executeUserCommand(String(actor), token, input),
    ]);
    expect(fetch.mock.calls.filter(([, init]) => init.method === "POST")).toHaveLength(1);
    expect(await AdminAudit.countDocuments()).toBe(1);
    expect((await AdminPaymentOperation.findOne().lean())?.state).toBe("submitted");
    expect((await Subscription.findOne().lean())?.status).toBe("active");
    await expect(
      executeUserCommand(String(actor), token, { ...input, operationId: crypto.randomUUID() }),
    ).rejects.toMatchObject({ status: 409 });
  });
  it("freezes an ambiguous refund response and never sends it again", async () => {
    await financialFixture();
    const fetch = providerMock({ lostResponse: true });
    vi.stubGlobal("fetch", fetch);
    const input = refundCommand();
    expect((await executeUserCommand(String(actor), token, input)).providerState).toBe("uncertain");
    expect((await executeUserCommand(String(actor), token, input)).providerState).toBe("uncertain");
    expect(fetch.mock.calls.filter(([, init]) => init.method === "POST")).toHaveLength(1);
  });
  it("rejects changed totals without sending a refund and records the reconciliation hold", async () => {
    await financialFixture();
    const fetch = providerMock({ wrongTotal: true });
    vi.stubGlobal("fetch", fetch);
    expect((await executeUserCommand(String(actor), token, refundCommand())).providerState).toBe(
      "uncertain",
    );
    expect(fetch.mock.calls.filter(([, init]) => init.method === "POST")).toHaveLength(0);
  });
  it("audit failure rolls the intent back and prevents any provider call", async () => {
    await financialFixture();
    const fetch = providerMock();
    vi.stubGlobal("fetch", fetch);
    vi.spyOn(AdminAudit, "create").mockRejectedValueOnce(new Error("audit unavailable"));
    await expect(executeUserCommand(String(actor), token, refundCommand())).rejects.toThrow();
    expect(await AdminPaymentOperation.countDocuments()).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
  });
  it("confirms period-end cancellation without directly altering the trusted local subscription", async () => {
    await financialFixture();
    const fetch = providerMock();
    vi.stubGlobal("fetch", fetch);
    const result = await executeUserCommand(String(actor), token, {
      ...command("paddle.cancel"),
      subscriptionId: subId,
      financialConfirmation: `CANCEL ${subId}`,
    });
    expect(result.providerState).toBe("confirmed");
    expect(JSON.parse(String(fetch.mock.calls.at(-1)?.[1].body))).toEqual({
      effective_from: "next_billing_period",
    });
    expect((await Subscription.findOne().lean())?.status).toBe("active");
  });
});

describe("financial rejection and crash guards", () => {
  for (const option of [
    "expired",
    "existingAdjustment",
    "wrongCustomer",
    "missingCapture",
  ] as const) {
    it(`does not send a refund for ${option}`, async () => {
      await financialFixture();
      const fetch = providerMock({ [option]: true });
      vi.stubGlobal("fetch", fetch);
      expect((await executeUserCommand(String(actor), token, refundCommand())).providerState).toBe(
        "uncertain",
      );
      expect(fetch.mock.calls.filter(([, init]) => init.method === "POST")).toHaveLength(0);
    });
  }
  it("never reclaims a sending slot left by an interrupted process", async () => {
    await financialFixture();
    const fetch = providerMock();
    vi.stubGlobal("fetch", fetch);
    const input = refundCommand();
    await executeUserCommand(String(actor), token, input);
    await AdminPaymentOperation.updateOne(
      { operationId: input.operationId },
      { $set: { state: "sending" } },
    );
    fetch.mockClear();
    expect((await executeUserCommand(String(actor), token, input)).providerState).toBe("sending");
    expect(fetch).not.toHaveBeenCalled();
  });
  it("does not replay an old audited command through a revoked admin session", async () => {
    const input = command();
    await executeUserCommand(String(actor), token, input);
    await Session.deleteMany({ userId: actor });
    await expect(executeUserCommand(String(actor), token, input)).rejects.toMatchObject({
      status: 401,
    });
    expect(await AdminAudit.countDocuments()).toBe(1);
  });
});
