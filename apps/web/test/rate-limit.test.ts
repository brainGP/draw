import { describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/errors";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/session", () => ({ getCurrentUser: async () => null }));
vi.mock("next/server", () => ({ connection: async () => {} }));
const { createRateLimiter, checkpointLimiter, roomStreamLimiter, canvasSyncLimiter } =
  await import("@/lib/api/rate-limit");
const { jsonError } = await import("@/lib/api/route");

describe("createRateLimiter", () => {
  it("allows `limit` calls per window per key, then throws 429 with a retry time", () => {
    const rl = createRateLimiter({ limit: 3, windowMs: 60_000 });
    for (let i = 0; i < 3; i++) rl.check("u1", 1_000);
    rl.check("u2", 1_000); // other keys are independent
    let err: unknown;
    try {
      rl.check("u1", 31_000);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(429);
    expect((err as ApiError).details).toEqual({ retryAfterSeconds: 30 });
    rl.check("u1", 61_000); // new window
  });

  it("keeps memory bounded", () => {
    const rl = createRateLimiter({ limit: 1, windowMs: 1_000, maxKeys: 4 });
    for (let i = 0; i < 100; i++) rl.check(`k${i}`, 0);
    rl.check("k99-again", 0);
  });

  it("429 responses carry Retry-After", async () => {
    const res = jsonError(new ApiError(429, "RATE_LIMITED", "slow down", { retryAfterSeconds: 7 }));
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("7");
  });

  it("checkpoints and room streams have their own, tighter budgets", () => {
    const user = "budget-user";
    const t = 5_000_000;
    for (let i = 0; i < 12; i++) checkpointLimiter.check(user, t);
    expect(() => checkpointLimiter.check(user, t)).toThrow(ApiError);
    // The sync budget is separate: checkpoints don't use it up, nor the other way round.
    canvasSyncLimiter.check(user, t);
    for (let i = 0; i < 30; i++) roomStreamLimiter.check(user, t);
    expect(() => roomStreamLimiter.check(user, t)).toThrow(ApiError);
  });
});
