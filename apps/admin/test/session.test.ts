import { afterEach, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({ auth: vi.fn(), connection: vi.fn() }));
vi.mock("@admin/auth", () => ({ auth: state.auth }));
vi.mock("next/server", () => ({ connection: state.connection }));
import { getCurrentAdminUser } from "../lib/auth/session";

afterEach(() => vi.resetAllMocks());
it("reads the admin Auth.js instance at request time and returns only its user ID", async () => {
  state.auth.mockResolvedValue({
    user: { id: "a".repeat(24), email: "private@example.com", name: "Admin" },
  });
  expect(await getCurrentAdminUser()).toEqual({ id: "a".repeat(24) });
  expect(state.connection).toHaveBeenCalledOnce();
});
it("treats a missing or revoked admin session as signed out", async () => {
  state.auth.mockResolvedValue(null);
  expect(await getCurrentAdminUser()).toBeNull();
  state.auth.mockResolvedValue({ user: {} });
  expect(await getCurrentAdminUser()).toBeNull();
});
