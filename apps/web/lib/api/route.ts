import "server-only";
import { connection } from "next/server";
import { Error as MongooseError } from "mongoose";
import { z } from "zod";
import { getCurrentUser, type CurrentUser } from "@/lib/auth/session";
import { readBodyLimited } from "@/lib/api/body";

import { ApiError, type ApiErrorBody } from "@/lib/api/errors";
import { errorSummary } from "@/lib/log/error-summary";

type Ctx<P> = { params: Promise<P> };

type Options<B extends z.ZodType | undefined> = {
  /** Require a signed-in user (default true). */
  auth?: boolean;
  /** Validate the JSON body with this schema. */
  body?: B;
};

type HandlerArgs<P, B> = {
  req: Request;
  params: P;
  user: CurrentUser | null;
  body: B extends z.ZodType ? z.infer<B> : undefined;
  requestId: string;
};

const MAX_JSON_BYTES = 1_000_000;

export function jsonError(err: ApiError, requestId?: string): Response {
  const body: ApiErrorBody = {
    error: { code: err.code, message: err.message, details: err.details, requestId },
  };
  const headers: Record<string, string> = { "Cache-Control": "no-store" };
  const retry = (err.details as { retryAfterSeconds?: unknown } | undefined)?.retryAfterSeconds;
  if (err.status === 429 && typeof retry === "number") headers["Retry-After"] = String(retry);
  return Response.json(body, { status: err.status, headers });
}

/**
 * Wraps a route handler with: auth check, same-origin check for mutations, JSON body
 * parsing + zod validation, and consistent error mapping. Unknown errors are logged
 * with a request id and returned as a generic 500 (no stack traces leak).
 */
export function withRoute<P = Record<string, never>, B extends z.ZodType | undefined = undefined>(
  options: Options<B>,
  handler: (args: HandlerArgs<P, B>) => Promise<Response>,
) {
  const requireAuth = options.auth ?? true;

  return async (req: Request, ctx: Ctx<P>): Promise<Response> => {
    // API responses are always per-request (never prerendered at build time).
    await connection();
    const requestId = crypto.randomUUID();
    try {
      if (req.method !== "GET" && req.method !== "HEAD") assertSameOrigin(req);

      const user = await getCurrentUser();
      if (requireAuth && !user) throw ApiError.unauthorized();

      let body: unknown = undefined;
      if (options.body) {
        const raw = await readJson(req);
        body = options.body.parse(raw); // ZodError → 400 below
      }

      const params = (await ctx.params) as P;
      return await handler({
        req,
        params,
        user,
        body: body as HandlerArgs<P, B>["body"],
        requestId,
      });
    } catch (err) {
      // The client went away mid-request (page closed): nothing to report.
      if (req.signal.aborted) {
        return jsonError(new ApiError(400, "ABORTED", "Request was cancelled"), requestId);
      }
      if (err instanceof ApiError) return jsonError(err, requestId);
      if (err instanceof z.ZodError) return jsonError(validationError(err), requestId);
      // A value that can't be cast to the schema type (e.g. a malformed id) is a client
      // error. The message is generic: cast details name internal fields.
      if (err instanceof MongooseError.CastError) {
        return jsonError(ApiError.badRequest("Invalid request"), requestId);
      }
      console.error(JSON.stringify({ level: "error", requestId, msg: errorSummary(err) }));
      return jsonError(new ApiError(500, "INTERNAL", "Something went wrong"), requestId);
    }
  };
}

/** Maps a ZodError to a 400 whose message is the first problem and details lists them by field. */
export function validationError(err: z.ZodError): ApiError {
  const fields: Record<string, string> = {};
  for (const issue of err.issues) {
    const key = issue.path.join(".") || "_";
    fields[key] ??= issue.message;
  }
  return ApiError.badRequest(err.issues[0]?.message ?? "Invalid request", { fields });
}

/**
 * Reads a JSON body with a streaming byte limit (see readBodyLimited) and a content-type
 * check. Validation is done by the caller. An empty body reads as `undefined`.
 */
export async function readJson(req: Request, maxBytes = MAX_JSON_BYTES): Promise<unknown> {
  if (!req.headers.get("content-type")?.includes("application/json")) {
    throw ApiError.badRequest("Expected application/json");
  }
  const bytes = await readBodyLimited(req, maxBytes);
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw ApiError.badRequest("Malformed JSON");
  }
  if (text.trim() === "") return undefined;
  try {
    return JSON.parse(text);
  } catch {
    throw ApiError.badRequest("Malformed JSON");
  }
}

/** CSRF defence for cookie-authenticated mutations: the Origin must match the host. */
function assertSameOrigin(req: Request) {
  const origin = req.headers.get("origin");
  if (!origin) throw ApiError.forbidden("Missing Origin header");
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  let originHost: string;
  try {
    originHost = new URL(origin).host;
  } catch {
    throw ApiError.forbidden("Invalid Origin header");
  }
  if (!host || originHost !== host) throw ApiError.forbidden("Cross-origin request blocked");
}
