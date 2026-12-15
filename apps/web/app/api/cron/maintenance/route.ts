import { timingSafeEqual } from "node:crypto";
import { runMaintenance } from "@/lib/maintenance/run";

/** The daily clean-up (lib/maintenance/run.ts) works in batches up to ~4 minutes. */
export const maxDuration = 300;

/**
 * GET /api/cron/maintenance: called by the daily schedule only. The caller must send
 * `Authorization: Bearer <CRON_SECRET>` (the scheduler does); without CRON_SECRET set on the
 * server, the route refuses everyone. Replies with counts only.
 */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return Response.json({ error: "Not set up" }, { status: 503 });
  const got = Buffer.from(req.headers.get("authorization") ?? "");
  const want = Buffer.from(`Bearer ${secret}`);
  if (got.length !== want.length || !timingSafeEqual(got, want)) {
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }
  const result = await runMaintenance();
  console.log(JSON.stringify({ level: "info", msg: "maintenance", ...result }));
  return Response.json(result, { headers: { "Cache-Control": "no-store" } });
}
