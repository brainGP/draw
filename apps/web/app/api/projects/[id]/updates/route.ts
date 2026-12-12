import { readBodyLimited } from "@/lib/api/body";
import { ApiError } from "@/lib/api/errors";
import { withRoute } from "@/lib/api/route";
import { canvasUpdateLimiter } from "@/lib/api/rate-limit";
import { appendUpdate, MAX_UPDATE_BYTES } from "@/lib/sync/service";

type Params = { id: string };

/** POST a Yjs update (raw bytes) made on a room canvas; it reaches the room live. */
export const POST = withRoute<Params>({}, async ({ req, params, user }) => {
  canvasUpdateLimiter.check(user!.id);
  if (!req.headers.get("content-type")?.includes("application/octet-stream")) {
    throw ApiError.badRequest("Expected application/octet-stream");
  }
  const bytes = await readBodyLimited(req, MAX_UPDATE_BYTES);
  const saved = await appendUpdate(user!.id, params.id, bytes);
  return Response.json(saved, { status: 201, headers: { "Cache-Control": "no-store" } });
});
