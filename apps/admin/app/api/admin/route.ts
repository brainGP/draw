import { unstable_rethrow } from "next/navigation";
import { ApiError } from "@/lib/api/errors";
import { getAdminView } from "@admin/lib/admin/service";
import type { AdminParams } from "@admin/lib/admin/query";

/** GET only; a separate admin session is required even for direct API access. */
export async function GET(req: Request) {
  const headers: Record<string, string> = {
    "Cache-Control": "private, no-store",
    "X-Robots-Tag": "noindex, nofollow",
  };
  try {
    const search = new URL(req.url).searchParams;
    const params: AdminParams = {};
    for (const key of ["section", "before", "id"]) {
      const all = search.getAll(key);
      if (all.length) params[key] = all.length === 1 ? all[0] : all;
    }
    return Response.json(await getAdminView(params), { headers });
  } catch (err) {
    // Request-time APIs interrupt prerendering; let Next.js handle those signals.
    unstable_rethrow(err);
    if (err instanceof ApiError) {
      const retry = (err.details as { retryAfterSeconds?: unknown } | undefined)?.retryAfterSeconds;
      if (err.status === 429 && typeof retry === "number") headers["Retry-After"] = String(retry);
      return Response.json(
        { error: { code: err.code, message: err.message } },
        { status: err.status, headers },
      );
    }
    const requestId = crypto.randomUUID();
    console.error(JSON.stringify({ level: "error", msg: "admin read failed", requestId }));
    return Response.json(
      { error: { code: "INTERNAL", message: "Admin data is unavailable", requestId } },
      { status: 500, headers },
    );
  }
}
