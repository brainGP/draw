import { expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({ set: vi.fn(), connect: vi.fn() }));
vi.mock("mongoose", () => ({ default: state }));
vi.mock("@/lib/env", () => ({
  serverEnv: () => ({
    MONGODB_URI: "mongodb://fixture.invalid/admin",
    MONGODB_DB: "fixture",
    MONGODB_MAX_POOL_SIZE: 10,
  }),
}));

it("disables automatic DDL in every environment, retries a failed connection and reuses the pool", async () => {
  // Vitest 5 clears mock call history before each test. Initialize inside the measured test.
  const { connectAdminDB } = await import("../lib/db/connect");
  state.connect
    .mockRejectedValueOnce(new Error("synthetic connection failure"))
    .mockResolvedValue(state);
  await expect(connectAdminDB()).rejects.toThrow("synthetic connection failure");
  expect(await connectAdminDB()).toBe(state);
  expect(await connectAdminDB()).toBe(state);
  expect(state.connect).toHaveBeenCalledTimes(2);
  expect(state.set).toHaveBeenCalledWith("autoCreate", false);
  expect(state.set).toHaveBeenCalledWith("autoIndex", false);
  expect(state.connect.mock.calls[1][1]).toMatchObject({
    autoCreate: false,
    autoIndex: false,
    serverSelectionTimeoutMS: 5000,
  });
});
