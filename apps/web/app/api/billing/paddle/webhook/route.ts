import { connection } from "next/server";
import { readBodyLimited } from "@/lib/api/body";
import { errorSummary } from "@/lib/log/error-summary";
import { paddleConfig, PaddleConfigError } from "@/lib/billing/paddle/config";
import {
  handlePaddleEvent,
  RetryLater,
  verifyPaddleSignature,
  type PaddleEvent,
} from "@/lib/billing/paddle/webhook";

/** Paddle notifications are small JSON documents; anything bigger isn't one. */
const MAX_BYTES = 512 * 1024;

function answer(status: number, body: Record<string, unknown>) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

function log(level: "info" | "warn" | "error", msg: string, extra: Record<string, unknown> = {}) {
  console[level === "info" ? "log" : level](JSON.stringify({ level, msg, ...extra }));
}

/**
 * POST /api/billing/paddle/webhook: Paddle's notification destination (stage C3, step 3).
 *
 * Not a browser route: no session and no same-origin check. Instead every request must carry
 * a valid `Paddle-Signature` over the raw body (lib/billing/paddle/webhook.ts), checked before
 * the body is parsed. Answers 200 for anything applied or deliberately ignored, so Paddle stops
 * retrying; 401 for a bad signature; 503 when Paddle isn't set up here or the event can't be
 * applied yet; 500 for anything unexpected (Paddle retries both).
 */
export async function POST(req: Request): Promise<Response> {
  await connection();
  let config;
  try {
    config = paddleConfig();
  } catch (err) {
    if (err instanceof PaddleConfigError) {
      log("error", "paddle webhook: not configured", { problem: err.message });
      return answer(503, { error: "not configured" });
    }
    throw err;
  }

  let raw: string;
  try {
    raw = new TextDecoder("utf-8", { fatal: true }).decode(await readBodyLimited(req, MAX_BYTES));
  } catch {
    return answer(400, { error: "unreadable body" });
  }
  if (!verifyPaddleSignature(req.headers.get("paddle-signature"), raw, config.webhookSecret)) {
    log("warn", "paddle webhook: bad signature");
    return answer(401, { error: "bad signature" });
  }

  let event: PaddleEvent;
  try {
    event = JSON.parse(raw) as PaddleEvent;
  } catch {
    return answer(400, { error: "malformed JSON" });
  }
  if (!event || typeof event !== "object") return answer(400, { error: "malformed event" });
  const meta = {
    eventId: typeof event.event_id === "string" ? event.event_id.slice(0, 40) : undefined,
    type: typeof event.event_type === "string" ? event.event_type.slice(0, 60) : undefined,
  };

  try {
    const result = await handlePaddleEvent(event, config);
    log("info", "paddle webhook", { ...meta, ...result });
    return answer(200, { ok: true });
  } catch (err) {
    if (err instanceof RetryLater) {
      log("warn", "paddle webhook: retry later", { ...meta, reason: err.message });
      return answer(503, { error: "retry later" });
    }
    log("error", "paddle webhook: failed", { ...meta, error: errorSummary(err) });
    return answer(500, { error: "failed" });
  }
}
