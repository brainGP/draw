import { z } from "zod";
import { withRoute } from "@/lib/api/route";
import { ApiError } from "@/lib/api/errors";
import { canvasSyncLimiter, checkpointLimiter } from "@/lib/api/rate-limit";
import { loadProjectAccess } from "@/lib/projects/service";
import { checkpointRoomCanvas, readRoomRecovery } from "@/lib/sync/canvas-store";

const input = z.object({
  epoch: z.number().int().nonnegative(),
  revision: z.number().int().nonnegative().optional(),
  requestId: z.string().uuid().optional(),
  confirmResetUndo: z.literal(true).optional(),
});

export const POST = withRoute<{ id: string }, typeof input>(
  { body: input },
  async ({ user, params, body }) => {
    checkpointLimiter.check(user!.id);
    const { project } = await loadProjectAccess(user!.id, params.id, "edit");
    if (String(project.ownerId) !== user!.id)
      throw ApiError.forbidden("Only the owner can checkpoint this canvas");
    if (body.requestId && (body.confirmResetUndo !== true || body.revision === undefined))
      throw ApiError.badRequest("Explicit confirmation and preview revision required");
    const result = await checkpointRoomCanvas({
      projectId: project._id,
      ownerId: project.ownerId,
      ...body,
    });
    return Response.json(result, { headers: { "Cache-Control": "private, no-store" } });
  },
);

export const GET = withRoute<{ id: string }>({}, async ({ user, params, req }) => {
  canvasSyncLimiter.check(user!.id);
  const { project } = await loadProjectAccess(user!.id, params.id, "view");
  if (String(project.ownerId) !== user!.id)
    throw ApiError.forbidden("Only the owner can export recovery data");
  const raw = new URL(req.url).searchParams.get("epoch");
  if (raw === null)
    return Response.json(
      {
        enabled: process.env.CANVAS_CHECKPOINT_ENABLED === "true",
        epoch: project.canvasEpoch ?? 0,
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  if (!/^(0|[1-9][0-9]*)$/.test(raw) || !Number.isSafeInteger(Number(raw)))
    throw ApiError.badRequest("Invalid generation");
  // A recovery export reads every row of a generation into one answer.
  checkpointLimiter.check(user!.id);
  const epoch = Number(raw),
    rows = await readRoomRecovery(project._id, epoch);
  return Response.json(
    { format: "canvastogether-recovery-rows-v1", projectId: params.id, epoch, rows },
    {
      headers: {
        "Cache-Control": "private, no-store",
        "Content-Disposition": `attachment; filename="canvas-${params.id}-epoch-${epoch}.json"`,
      },
    },
  );
});
