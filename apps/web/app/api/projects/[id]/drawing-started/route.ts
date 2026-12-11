import { readBodyLimited } from "@/lib/api/body";
import { withRoute } from "@/lib/api/route";
import { markDrawingStarted } from "@/lib/projects/service";

/**
 * POST: "artwork was first saved on a device" (F8). Owner or editor. Idempotent.
 *
 * Carries no data at all: any request body is rejected (413) before anything is written, so
 * artwork, strokes or document bytes can never be sent to the server through this route.
 */
export const POST = withRoute<{ id: string }>({}, async ({ req, params, user }) => {
  await readBodyLimited(req, 0);
  const drawingStartedAt = await markDrawingStarted(user!.id, params.id);
  return Response.json(
    { drawingStartedAt: drawingStartedAt.toISOString() },
    { headers: { "Cache-Control": "private, no-store" } },
  );
});
