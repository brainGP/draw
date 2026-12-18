import { readBodyLimited } from "@/lib/api/body";
import { ApiError } from "@/lib/api/errors";
import { withRoute } from "@/lib/api/route";
import { canvasUpdateLimiter } from "@/lib/api/rate-limit";
import { decodeBody } from "@/lib/sync/codec";
import { requestCanvasEpoch } from "@/lib/sync/epoch";
import {
  appendUpdate,
  MAX_SOLO_SAVE_RAW_BYTES,
  MAX_SOLO_SAVE_WIRE_BYTES,
} from "@/lib/sync/service";

type Params = { id: string };

/**
 * POST a Yjs update (raw bytes, gzipped when the client sets X-Body-Encoding: gzip). On a
 * room canvas it reaches the room live; on a solo canvas it is merged into the saved copy.
 * A room canvas's answer includes `historyUsed`, how full its history now is.
 */
export const POST = withRoute<Params>({}, async ({ req, params, user }) => {
  canvasUpdateLimiter.check(user!.id);
  if (!req.headers.get("content-type")?.includes("application/octet-stream")) {
    throw ApiError.badRequest("Expected application/octet-stream");
  }
  const sent = await readBodyLimited(req, MAX_SOLO_SAVE_WIRE_BYTES);
  const bytes = await decodeBody(req, sent, MAX_SOLO_SAVE_RAW_BYTES);
  const saved = await appendUpdate(user!.id, params.id, bytes, requestCanvasEpoch(req));
  return Response.json(saved, { status: 201, headers: { "Cache-Control": "no-store" } });
});
