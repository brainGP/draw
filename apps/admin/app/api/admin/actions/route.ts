import { connection } from "next/server";
import { cookies } from "next/headers";
import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { requireAdmin } from "@admin/lib/admin/access";
import { executeUserCommand } from "@admin/lib/admin/mutations";
import { adminWriteLimiter } from "@admin/lib/admin/rate-limit";
import { readBodyLimited } from "@/lib/api/body";
import { ApiError } from "@/lib/api/errors";

export async function POST(req: Request) {
  await connection();
  const headers = { "Cache-Control": "private, no-store" };
  try {
    if (
      req.headers.get("origin") !== new URL(req.url).origin ||
      (req.headers.has("sec-fetch-site") && req.headers.get("sec-fetch-site") !== "same-origin")
    )
      throw ApiError.forbidden("Cross-origin admin change refused.");
    const actor = await requireAdmin();
    adminWriteLimiter.check(actor.id);
    if (!req.headers.get("content-type")?.startsWith("application/json"))
      throw ApiError.badRequest("Expected application/json");
    const secure =
      process.env.NODE_ENV === "production" || /^https:/i.test(process.env.AUTH_URL ?? "");
    const token = (await cookies()).get(
      `${secure ? "__Host-" : ""}admin.authjs.session-token`,
    )?.value;
    if (!token) throw ApiError.unauthorized();
    const bytes = await readBodyLimited(req, 8192);
    let body: unknown;
    try {
      body = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    } catch {
      throw ApiError.badRequest("Invalid JSON body");
    }
    return Response.json(await executeUserCommand(actor.id, token, body), { headers });
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof z.ZodError)
      return Response.json(
        { error: { code: "BAD_REQUEST", message: error.issues[0]?.message ?? "Invalid command" } },
        { status: 400, headers },
      );
    if (error instanceof ApiError)
      return Response.json(
        { error: { code: error.code, message: error.message } },
        { status: error.status, headers },
      );
    const requestId = crypto.randomUUID();
    console.error(JSON.stringify({ level: "error", msg: "admin command failed", requestId }));
    return Response.json(
      {
        error: {
          code: "INTERNAL",
          message: "Change could not be confirmed. Retry with the same operation ID.",
          requestId,
        },
      },
      { status: 500, headers },
    );
  }
}
