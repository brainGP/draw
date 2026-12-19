import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Adapter } from "next-auth/adapters";
const state = vi.hoisted(() => ({ find: vi.fn() }));
vi.mock("@/models/Session", () => ({ Session: { findOne: state.find } }));
import { adminSessionAdapter } from "../lib/auth/session-adapter";
import { ADMIN_SESSION_MAX_AGE_MS, createAdminSessionToken } from "../lib/auth/session-policy";

const id = "a".repeat(24),
  now = new Date("2026-12-19T00:00:00Z");
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("ADMIN_USER_IDS", id);
});
afterEach(() => vi.unstubAllEnvs());
function setup() {
  const token = createAdminSessionToken();
  const row = {
    userId: id,
    createdAt: new Date(now.getTime() - 1000),
    expires: new Date(now.getTime() + 60_000),
  };
  state.find.mockImplementation(() => ({ select: () => ({ lean: async () => row }) }));
  const base = {
    createSession: vi.fn(async (s) => s),
    getSessionAndUser: vi.fn(async () => ({
      session: { sessionToken: token, userId: id, expires: row.expires },
      user: { id, email: "admin@example.com", emailVerified: null },
    })),
    updateSession: vi.fn(async (s) => s),
    deleteSession: vi.fn(),
  };
  const connect = vi.fn();
  const adapter = adminSessionAdapter(base as unknown as Adapter, connect, () => now);
  return { token, row, base, connect, adapter };
}
describe("admin session issuance boundary", () => {
  it("refuses public-site tokens without reading, renewing or deleting their rows", async () => {
    const t = setup(),
      publicToken = "public-session-fixture";
    expect(await t.adapter.getSessionAndUser!(publicToken)).toBeNull();
    expect(
      await t.adapter.updateSession!({ sessionToken: publicToken, expires: t.row.expires }),
    ).toBeNull();
    await t.adapter.deleteSession!(publicToken);
    expect(t.connect).not.toHaveBeenCalled();
    expect(t.base.getSessionAndUser).not.toHaveBeenCalled();
    expect(t.base.deleteSession).not.toHaveBeenCalled();
    await expect(
      t.adapter.createSession!({ sessionToken: publicToken, userId: id, expires: t.row.expires }),
    ).rejects.toThrow("issuance refused");
  });
  it("requires an actual matching row and a currently allowlisted owner", async () => {
    const t = setup();
    expect(await t.adapter.getSessionAndUser!(t.token)).toHaveProperty("user.id", id);
    vi.stubEnv("ADMIN_USER_IDS", "");
    expect(await t.adapter.getSessionAndUser!(t.token)).toBeNull();
    vi.stubEnv("ADMIN_USER_IDS", id);
    state.find.mockReturnValue({ select: () => ({ lean: async () => null }) });
    expect(await t.adapter.getSessionAndUser!(t.token)).toBeNull();
  });
  it("enforces an absolute eight-hour cap even if another reader renewed the stored expiry", async () => {
    const t = setup();
    t.row.createdAt = new Date(now.getTime() - ADMIN_SESSION_MAX_AGE_MS);
    t.row.expires = new Date(now.getTime() + ADMIN_SESSION_MAX_AGE_MS);
    expect(await t.adapter.getSessionAndUser!(t.token)).toBeNull();
    expect(
      await t.adapter.updateSession!({ sessionToken: t.token, expires: t.row.expires }),
    ).toBeNull();
    expect(t.base.getSessionAndUser).not.toHaveBeenCalled();
    expect(t.base.updateSession).not.toHaveBeenCalled();
  });
  it("caps issuance and renewal, rejects malformed timestamps and does not reassign session ownership", async () => {
    const t = setup(),
      longExpiry = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
    await t.adapter.createSession!({ sessionToken: t.token, userId: id, expires: longExpiry });
    expect(t.base.createSession.mock.calls[0][0].expires.getTime()).toBe(
      now.getTime() + ADMIN_SESSION_MAX_AGE_MS,
    );
    await t.adapter.updateSession!({
      sessionToken: t.token,
      userId: "b".repeat(24),
      expires: longExpiry,
    });
    expect(t.base.updateSession.mock.calls[0][0]).not.toHaveProperty("userId");
    expect(t.base.updateSession.mock.calls[0][0].expires.getTime()).toBe(
      t.row.createdAt.getTime() + ADMIN_SESSION_MAX_AGE_MS,
    );
    t.row.createdAt = new Date(NaN);
    expect(await t.adapter.getSessionAndUser!(t.token)).toBeNull();
  });
  it("allows admin logout after role removal, but cannot issue a new session", async () => {
    const t = setup();
    vi.stubEnv("ADMIN_USER_IDS", "");
    await t.adapter.deleteSession!(t.token);
    expect(t.base.deleteSession).toHaveBeenCalledWith(t.token);
    await expect(
      t.adapter.createSession!({ sessionToken: t.token, userId: id, expires: t.row.expires }),
    ).rejects.toThrow("issuance refused");
  });
  it("rejects a revoked session or changed owner between the two session reads", async () => {
    const t = setup();
    t.base.getSessionAndUser.mockResolvedValueOnce(null as never);
    expect(await t.adapter.getSessionAndUser!(t.token)).toBeNull();
    const result = await t.base.getSessionAndUser();
    result.user.id = "b".repeat(24);
    t.base.getSessionAndUser.mockResolvedValueOnce(result);
    expect(await t.adapter.getSessionAndUser!(t.token)).toBeNull();
  });
});
