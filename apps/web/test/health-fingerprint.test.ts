import { afterEach, describe, expect, it, vi } from "vitest";
import { redisFingerprint } from "@/lib/realtime/tickets";
// The realtime service's own function: both sides must compute the same value.
import { redisFingerprint as serviceFingerprint } from "../../realtime/src/ticket";

vi.mock("@/lib/db/connect", () => ({ pingDB: async () => 3 }));
vi.mock("next/server", async (orig) => ({
  ...(await orig<typeof import("next/server")>()),
  connection: async () => {},
}));
const health = await import("@/app/api/health/route");

/**
 * The site's /api/health and the realtime service's /healthz report the same opaque
 * fingerprint exactly when they share Redis database, prefix and secret: a mismatch (strokes
 * published where the site doesn't listen) shows at a glance, and nothing secret is exposed.
 */
const SECRET = "k".repeat(40);
const URL_A = "rediss://default:pw-a@crisp-liger-1.upstash.io:6379";

describe("Redis fingerprint", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("is the same on both sides, and changes with database, prefix or secret only", () => {
    const fp = redisFingerprint(SECRET, URL_A, "dt-prod:");
    expect(fp).toMatch(/^[0-9a-f]{12}$/);
    expect(serviceFingerprint(SECRET, URL_A, "dt-prod:")).toBe(fp);
    // The password (or user) doesn't matter: the same database with a rotated token matches.
    expect(
      redisFingerprint(SECRET, "rediss://default:other@CRISP-LIGER-1.upstash.io", "dt-prod:"),
    ).toBe(fp);
    for (const other of [
      redisFingerprint(SECRET, "rediss://default:pw-a@tokyo-db-2.upstash.io:6379", "dt-prod:"),
      redisFingerprint(SECRET, URL_A, "dt-preview:"),
      redisFingerprint("z".repeat(40), URL_A, "dt-prod:"),
      redisFingerprint(SECRET, "rediss://default:pw-a@crisp-liger-1.upstash.io:6379/1", "dt-prod:"),
    ])
      expect(other).not.toBe(fp);
    expect(redisFingerprint(SECRET, "not a url", "dt:")).toBeNull();
  });

  it("/api/health reports it once the secret is set, and never the host, URL or secret", async () => {
    vi.stubEnv("REDIS_URL", URL_A);
    vi.stubEnv("REDIS_PREFIX", "dt-prod:");
    const without = (await (await health.GET()).json()) as Record<string, unknown>;
    expect(without).toEqual({ ok: true, db: "up", dbMs: 3 });

    vi.stubEnv("REALTIME_TICKET_SECRET", SECRET);
    const res = await health.GET();
    const body = (await res.json()) as { realtime?: { redis?: string } };
    expect(body.realtime?.redis).toBe(serviceFingerprint(SECRET, URL_A, "dt-prod:"));
    const text = JSON.stringify(body);
    for (const leak of ["crisp-liger", "pw-a", SECRET, "upstash"]) expect(text).not.toContain(leak);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });
});
