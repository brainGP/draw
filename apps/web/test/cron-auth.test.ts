import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import vercel from "../vercel.json";

const maintenance = vi.hoisted(() => vi.fn());
vi.mock("@/lib/maintenance/run", () => ({ runMaintenance: maintenance }));
const { GET } = await import("@/app/api/cron/maintenance/route");

const request = (authorization?: string) =>
  new Request("http://localhost/api/cron/maintenance", {
    headers: authorization ? { authorization } : {},
  });
beforeEach(() => {
  maintenance.mockReset();
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe("scheduled maintenance authorization", () => {
  it("targets the protected GET route once daily in UTC", () => {
    expect(vercel.crons).toEqual([{ path: "/api/cron/maintenance", schedule: "0 19 * * *" }]);
  });

  it("fails closed without a configured secret, without starting maintenance", async () => {
    vi.stubEnv("CRON_SECRET", "");
    expect((await GET(request())).status).toBe(503);
    expect(maintenance).not.toHaveBeenCalled();
  });

  it("rejects missing, incorrect and same-length incorrect credentials before any work", async () => {
    vi.stubEnv("CRON_SECRET", "cron-test-secret-only");
    for (const header of [
      undefined,
      "Bearer wrong",
      "Bearer cron-test-secret-onlX",
      "cron-test-secret-only",
    ]) {
      expect((await GET(request(header))).status).toBe(401);
    }
    expect(maintenance).not.toHaveBeenCalled();
  });

  it("accepts the scheduler's Bearer header and starts exactly one job", async () => {
    vi.stubEnv("CRON_SECRET", "cron-test-secret-only");
    maintenance.mockResolvedValue({ ran: true, done: true, errors: 0 });
    const result = await GET(request("Bearer cron-test-secret-only"));
    expect(result.status).toBe(200);
    expect(result.headers.get("cache-control")).toBe("no-store");
    expect(maintenance).toHaveBeenCalledTimes(1);
  });
});
