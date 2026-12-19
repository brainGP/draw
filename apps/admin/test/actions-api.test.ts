import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/errors";
const state = vi.hoisted(() => ({ require: vi.fn(), execute: vi.fn(), cookie: vi.fn() }));
vi.mock("next/server", () => ({ connection: async () => {} }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: state.cookie }) }));
vi.mock("@admin/lib/admin/access", () => ({ requireAdmin: state.require }));
vi.mock("@admin/lib/admin/mutations", () => ({ executeUserCommand: state.execute }));
import { POST } from "../app/api/admin/actions/route";
import { adminWriteLimiter } from "../lib/admin/rate-limit";
const actor = "a".repeat(24);
const req = (origin: string | null = "https://admin.test", body = "{}") =>
  new Request("https://admin.test/api/admin/actions", {
    method: "POST",
    headers: { ...(origin ? { Origin: origin } : {}), "Content-Type": "application/json" },
    body,
  });
beforeEach(() => {
  vi.resetAllMocks();
  adminWriteLimiter.reset();
  state.require.mockResolvedValue({ id: actor });
  state.cookie.mockReturnValue({ value: "ctadmin.fixture-token-never-returned-000000" });
  state.execute.mockResolvedValue({ changed: true });
});
afterEach(() => vi.restoreAllMocks());
describe("admin mutation HTTP boundary", () => {
  it("rejects absent/foreign origins before auth or command execution", async () => {
    for (const origin of [null, "https://foreign.test"])
      expect((await POST(req(origin))).status).toBe(403);
    expect(state.require).not.toHaveBeenCalled();
    expect(state.execute).not.toHaveBeenCalled();
  });
  it("uses the server identity and cookie, not a body actor", async () => {
    const response = await POST(req());
    expect(response.status).toBe(200);
    expect(state.execute).toHaveBeenCalledWith(
      actor,
      "ctadmin.fixture-token-never-returned-000000",
      {},
    );
    expect(await response.text()).not.toContain("ctadmin");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });
  it("denies unauthenticated calls, missing cookies and oversized bodies", async () => {
    state.require.mockRejectedValueOnce(ApiError.unauthorized());
    expect((await POST(req())).status).toBe(401);
    state.cookie.mockReturnValueOnce(undefined);
    expect((await POST(req())).status).toBe(401);
    expect((await POST(req(undefined, "x".repeat(8193)))).status).toBe(413);
    expect(state.execute).not.toHaveBeenCalled();
  });
  it("keeps setup/reauthentication failures explicit and unexpected errors redacted", async () => {
    state.execute.mockRejectedValueOnce(
      new ApiError(503, "AUDIT_NOT_READY", "Audit setup required"),
    );
    expect((await POST(req())).status).toBe(503);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    state.execute.mockRejectedValueOnce(new Error("sensitive-db-payload"));
    const response = await POST(req());
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain("sensitive-db-payload");
    expect(JSON.stringify(log.mock.calls)).not.toContain("sensitive-db-payload");
  });
});
