import { connection } from "next/server";
import { pingDB } from "@/lib/db/connect";
import { realtimeConfig } from "@/lib/realtime/config";
import { redisFingerprint } from "@/lib/realtime/tickets";

/**
 * Liveness + database reachability. Exposes no configuration details: once
 * REALTIME_TICKET_SECRET is set (before REALTIME_URL turns the service on, so the two can be
 * checked first), only an opaque fingerprint (lib/realtime/tickets.ts `redisFingerprint`) that
 * must equal the service's /healthz `redis`, so a Redis, prefix or secret mismatch between
 * the two shows at a glance.
 */
export async function GET() {
  await connection();
  const secret = process.env.REALTIME_TICKET_SECRET ?? "";
  const redis = realtimeConfig();
  const realtime =
    secret.length >= 32 && redis.mode === "redis"
      ? { redis: redisFingerprint(secret, redis.url, redis.prefix) }
      : undefined;
  try {
    const dbMs = await pingDB();
    return Response.json(
      { ok: true, db: "up", dbMs, ...(realtime ? { realtime } : {}) },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return Response.json(
      { ok: false, db: "down" },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}
