import { connection } from "next/server";
import { pingDB } from "@/lib/db/connect";

/** Liveness + database reachability. Exposes no configuration details. */
export async function GET() {
  await connection();
  try {
    const dbMs = await pingDB();
    return Response.json(
      { ok: true, db: "up", dbMs },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return Response.json(
      { ok: false, db: "down" },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
}
