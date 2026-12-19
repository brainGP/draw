import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Types } from "mongoose";
import { DynamicServerError } from "next/dist/client/components/hooks-server-context";
import { ApiError } from "@/lib/api/errors";

const state = vi.hoisted(() => ({
  session: vi.fn(),
  connect: vi.fn(),
  users: vi.fn(),
  projects: vi.fn(),
  rooms: vi.fn(),
  subscriptions: vi.fn(),
  job: vi.fn(),
  userCount: vi.fn(),
  projectCount: vi.fn(),
  roomCount: vi.fn(),
  subscriptionCount: vi.fn(),
  opens: vi.fn(),
  subscriptionById: vi.fn(),
}));
vi.mock("@admin/lib/auth/session", () => ({ getCurrentAdminUser: state.session }));
vi.mock("@admin/lib/db/connect", () => ({ connectAdminDB: state.connect }));
vi.mock("@/models/User", () => ({
  User: { find: state.users, estimatedDocumentCount: state.userCount },
}));
vi.mock("@/models/Project", () => ({
  Project: { find: state.projects, estimatedDocumentCount: state.projectCount },
}));
vi.mock("@/models/Room", () => ({
  Room: { find: state.rooms, estimatedDocumentCount: state.roomCount },
}));
vi.mock("@/models/Subscription", () => ({
  Subscription: {
    find: state.subscriptions,
    findById: state.subscriptionById,
    estimatedDocumentCount: state.subscriptionCount,
  },
}));
vi.mock("@/models/ProjectOpen", () => ({ ProjectOpen: { find: state.opens } }));
vi.mock("@/models/Job", () => ({ Job: { findById: state.job } }));
import { getAdminView } from "../lib/admin/service";
import { GET } from "../app/api/admin/route";
import { adminReadLimiter } from "../lib/admin/rate-limit";

const id = "a".repeat(24);
function chain(rows: unknown) {
  const q = {
    select: vi.fn(),
    sort: vi.fn(),
    limit: vi.fn(),
    maxTimeMS: vi.fn(),
    lean: vi.fn().mockResolvedValue(rows),
  };
  for (const key of ["select", "sort", "limit", "maxTimeMS"] as const) q[key].mockReturnValue(q);
  return q;
}
beforeEach(() => {
  adminReadLimiter.reset();
  vi.resetAllMocks();
  vi.stubEnv("ADMIN_USER_IDS", id);
  state.session.mockResolvedValue({ id });
  state.connect.mockResolvedValue(undefined);
});
afterEach(() => vi.unstubAllEnvs());

describe("admin data boundary", () => {
  it("requires a selected user/subscription before activity or provider reads", async () => {
    const fetch = vi.spyOn(globalThis, "fetch");
    try {
      for (const section of ["activity", "payments", "refunds"]) {
        expect((await getAdminView({ section })).rows).toEqual([]);
      }
      expect(state.connect).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      fetch.mockRestore();
    }
  });
  it("scopes activity to a validated account and bounds the indexed last-open query", async () => {
    const q = chain([
      { _id: id, userId: id, projectId: "b".repeat(24), openedAt: new Date(0), extra: "private" },
    ]);
    state.opens.mockReturnValue(q);
    const view = await getAdminView({ section: "activity", id });
    expect(state.opens.mock.calls[0][0].userId.toHexString()).toBe(id);
    expect(q.sort).toHaveBeenCalledWith({ openedAt: -1, projectId: -1 });
    expect(q.limit).toHaveBeenCalledWith(25);
    expect(q.maxTimeMS).toHaveBeenCalledWith(2500);
    expect(view.rows[0].values).toContain("1970-01-01 00:00:00 UTC");
    expect(JSON.stringify(view)).not.toContain("private");
    expect(view.notices.join(" ")).toContain("not a complete");
  });
  it("does not query providers for a missing or non-Paddle local subscription", async () => {
    const fetch = vi.spyOn(globalThis, "fetch");
    try {
      for (const row of [null, { source: "manual" }]) {
        state.subscriptionById.mockReturnValue(chain(row));
        const view = await getAdminView({ section: "refunds", id });
        expect(view.notices.join(" ")).toContain("No provider request");
      }
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      fetch.mockRestore();
    }
  });
  it("denies non-admin access to every new observation before any provider call", async () => {
    const fetch = vi.spyOn(globalThis, "fetch");
    state.session.mockResolvedValue(null);
    try {
      for (const section of ["services", "payments", "refunds", "activity"]) {
        const response = await GET(
          new Request(`https://admin.test/api/admin?section=${section}&id=${id}`),
        );
        expect(response.status).toBe(401);
      }
      expect(state.connect).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      fetch.mockRestore();
    }
  });
  it("rethrows Next.js dynamic-rendering signals without logging a database failure", async () => {
    const error = new DynamicServerError("request-time admin session");
    state.session.mockRejectedValue(error);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(GET(new Request("https://admin.test/api/admin"))).rejects.toBe(error);
      expect(log).not.toHaveBeenCalled();
      expect(state.connect).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });
  it("preserves prerender interruption signals from request URL access", async () => {
    // Cache Components uses this digest in the installed Next.js prerender interrupt.
    const error = Object.assign(new Error("request URL requires request time"), {
      digest: "NEXT_PRERENDER_INTERRUPTED",
    });
    const req = new Request("https://admin.test/api/admin");
    Object.defineProperty(req, "url", {
      get: () => {
        throw error;
      },
    });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(GET(req)).rejects.toBe(error);
      expect(log).not.toHaveBeenCalled();
      expect(state.session).not.toHaveBeenCalled();
      expect(state.connect).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });
  it("bounds an authorized client's read loop and returns a retry hint", async () => {
    for (let i = 0; i < 60; i++) await getAdminView({ section: "security" });
    const response = await GET(new Request("https://admin.test/api/admin?section=security"));
    expect(response.status).toBe(429);
    expect(Number(response.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(state.connect).not.toHaveBeenCalled();
  });
  it("rejects signed-out and ordinary users before queries, even on direct API access", async () => {
    for (const [session, status] of [
      [null, 401],
      [{ id: "b".repeat(24) }, 403],
    ] as const) {
      state.session.mockResolvedValue(session);
      const response = await GET(new Request("https://admin.test/api/admin?section=users"));
      expect(response.status).toBe(status);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      expect(state.connect).not.toHaveBeenCalled();
      expect(state.users).not.toHaveBeenCalled();
    }
  });
  it("revokes access on the next read even when a database session still exists", async () => {
    expect((await getAdminView({ section: "security" })).actorId).toBe(id);
    vi.stubEnv("ADMIN_USER_IDS", "");
    await expect(getAdminView({ section: "security" })).rejects.toMatchObject({ status: 403 });
  });
  it("bounds the user query and returns explicit DTOs, never tokens or full email", async () => {
    const rows = Array.from({ length: 25 }, (_, i) => ({
      _id: new Types.ObjectId((1000 - i).toString(16).padStart(24, "0")),
      username: "artist",
      email: "private@example.com",
      projectCount: 2,
      billing: { plan: "pro_monthly", proUntil: new Date(Date.now() + 100000) },
      billingCheckout: { token: "checkout-secret" },
      sessionToken: "session-secret",
      createdAt: new Date(),
    }));
    const q = chain(rows);
    state.users.mockReturnValue(q);
    const view = await getAdminView({ section: "users" });
    expect(q.limit).toHaveBeenCalledWith(25);
    expect(q.maxTimeMS).toHaveBeenCalledWith(2500);
    expect(q.sort).toHaveBeenCalledWith({ _id: -1 });
    expect(view.rows).toHaveLength(24);
    expect(view.next).toBe(String(rows[23]._id));
    const json = JSON.stringify(view);
    for (const secret of [
      "private@example.com",
      "checkout-secret",
      "session-secret",
      "billingCheckout",
    ])
      expect(json).not.toContain(secret);
    expect(view.rows[0].values[1]).toBe("Pro");
  });
  it("validates cursor filters and exact ID lookups without offset scans", async () => {
    state.users.mockReturnValue(chain([]));
    await getAdminView({ section: "users", before: id });
    expect(state.users.mock.calls[0][0]._id.$lt.toHexString()).toBe(id);
    await getAdminView({ section: "users", id });
    expect(state.users.mock.calls[1][0]._id.toHexString()).toBe(id);
    expect((await getAdminView({ section: "users", id })).next).toBeNull();
  });
  it("never selects room secrets and labels exact-expiry rows as expired", async () => {
    const q = chain([
      {
        _id: id,
        name: "Room",
        hostId: id,
        mode: "shared",
        status: "lobby",
        expiresAt: new Date(0),
        passcode: "1234",
        code: "SECRET",
      },
    ]);
    state.rooms.mockReturnValue(q);
    const view = await getAdminView({ section: "rooms" });
    expect(q.select).toHaveBeenCalledWith("_id name hostId mode status expiresAt updatedAt rev");
    expect(view.rows[0].values).toContain("Expired");
    expect(JSON.stringify(view)).not.toContain("SECRET");
    expect(JSON.stringify(view)).not.toContain("1234");
  });
  it("reads project metadata without artwork, blobs or collaborators", async () => {
    const q = chain([
      {
        _id: id,
        name: "Drawing",
        ownerId: id,
        canvasWidth: 800,
        canvasHeight: 600,
        deletedAt: new Date(),
        roomId: null,
      },
    ]);
    state.projects.mockReturnValue(q);
    const view = await getAdminView({ section: "canvases" });
    expect(view.rows[0].values).toContain("In trash");
    expect(q.select.mock.calls[0][0]).not.toMatch(/thumbnail|collaborators|state|data/);
  });
  it("shows pending provider cancellation without disclosing provider IDs", async () => {
    state.subscriptions.mockReturnValue(
      chain([
        {
          _id: id,
          userId: id,
          plan: "pro_yearly",
          status: "revoked",
          source: "provider",
          providerCancellationPending: true,
          externalId: "provider-secret",
        },
      ]),
    );
    const view = await getAdminView({ section: "billing" });
    expect(view.rows[0].values).toContain("Pending provider confirmation");
    expect(JSON.stringify(view)).not.toContain("provider-secret");
  });
  it("whitelists numeric maintenance counters and never exposes raw job result payloads", async () => {
    const result = Object.assign(Object.create({ errors: 999 }), {
      bytesSaved: 1024,
      secret: "job-secret",
      ms: "untrusted",
    });
    state.job.mockReturnValue(chain({ lastResult: result, lastRunAt: new Date(0) }));
    const view = await getAdminView({ section: "maintenance" });
    expect(view.rows.find((row) => row.id === "errors")?.values).toEqual(["Not recorded"]);
    expect(view.rows.find((row) => row.id === "bytesSaved")?.values).toEqual(["1,024"]);
    expect(JSON.stringify(view)).not.toContain("job-secret");
  });
  it("does not report an unknown or malformed maintenance lease as safely released", async () => {
    for (const row of [null, { leaseUntil: new Date(NaN) }]) {
      state.job.mockReturnValue(chain(row));
      const view = await getAdminView({ section: "maintenance" });
      expect(view.metrics.find((metric) => metric.label === "Lease")?.value).toBe("Not recorded");
    }
  });
  it("labels estimated counts rather than asserting live activity or revenue", async () => {
    for (const fn of [
      state.userCount,
      state.projectCount,
      state.roomCount,
      state.subscriptionCount,
    ])
      fn.mockReturnValue({ maxTimeMS: vi.fn().mockResolvedValue(100) });
    const view = await getAdminView({});
    expect(view.metrics).toHaveLength(4);
    expect(view.metrics.every((metric) => metric.hint.includes("Estimated"))).toBe(true);
  });
  it("rejects duplicate API filters and hides internal database errors", async () => {
    const invalid = await GET(
      new Request("https://admin.test/api/admin?section=users&section=billing"),
    );
    expect(invalid.status).toBe(400);
    expect(state.connect).not.toHaveBeenCalled();
    state.connect.mockRejectedValue(new Error("mongodb://secret-credentials"));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const response = await GET(new Request("https://admin.test/api/admin?section=users"));
      expect(response.status).toBe(500);
      expect(await response.text()).not.toContain("secret-credentials");
      expect(JSON.stringify(log.mock.calls)).not.toContain("secret-credentials");
    } finally {
      log.mockRestore();
    }
  });
  it("propagates a query timeout without returning a misleading empty success", async () => {
    const q = chain([]);
    q.lean.mockRejectedValue(new Error("timeout"));
    state.users.mockReturnValue(q);
    await expect(getAdminView({ section: "users" })).rejects.toThrow("timeout");
    expect(ApiError.forbidden().status).toBe(403);
  });
});
