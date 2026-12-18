import { readBodyLimited } from "@/lib/api/body";
import { ApiError } from "@/lib/api/errors";
import { withRoute } from "@/lib/api/route";
import { canvasSyncLimiter } from "@/lib/api/rate-limit";
import { binaryResponse } from "@/lib/sync/codec";
import { readCanvas } from "@/lib/sync/service";
import { requestCanvasEpoch } from "@/lib/sync/epoch";

type Params = { id: string };

/**
 * POST the copy's Yjs state vector (raw bytes, may be empty); the reply is everything the
 * server has that the copy lacks, and the `X-State-Vector` header (base64) says what the
 * server has, so the copy can send back what it lacks. POST only because the body is binary.
 * Room and solo canvases alike; large replies are gzipped (Content-Encoding). For a room
 * canvas, `X-History-Used` says how full its history is (1 = at the budget; see `historyUsed`
 * in lib/sync/canvas-store.ts).
 */
export const POST = withRoute<Params>({}, async ({ req, params, user }) => {
  canvasSyncLimiter.check(user!.id);
  if (!req.headers.get("content-type")?.includes("application/octet-stream")) {
    throw ApiError.badRequest("Expected application/octet-stream");
  }
  const sv = await readBodyLimited(req, 64_000);
  const { update, stateVector, historyUsed, epoch } = await readCanvas(
    user!.id,
    params.id,
    sv,
    requestCanvasEpoch(req),
  );
  return binaryResponse(req, update, {
    "Cache-Control": "private, no-store",
    "X-State-Vector": Buffer.from(stateVector).toString("base64"),
    "X-Canvas-Epoch": String(epoch),
    ...(historyUsed === null ? {} : { "X-History-Used": String(historyUsed) }),
  });
});
