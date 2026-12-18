import { Types } from "mongoose";
import { withRoute } from "@/lib/api/route";
import { entitlementsFor } from "@/lib/billing/entitlements";
import { entitlementClock } from "@/lib/billing/clock";
import { FREE_LIMITS } from "@/lib/billing/plans";
import { connectDB } from "@/lib/db/connect";
import { loadProjectAccess } from "@/lib/projects/service";
import { User } from "@/models/User";

/** Export rights belong to the viewer; the layer allowance belongs to the canvas owner. */
export const GET = withRoute({ auth: true }, async ({ user, req }) => {
  await connectDB();
  const projectId = new URL(req.url).searchParams.get("projectId");
  const project = projectId ? (await loadProjectAccess(user!.id, projectId, "view")).project : null;
  const viewer = await User.findById(new Types.ObjectId(user!.id)).select({ billing: 1 }).lean();
  const owner = project
    ? project.ownerId.toString() === user!.id
      ? viewer
      : await User.findById(project.ownerId).select({ billing: 1 }).lean()
    : null;
  const now = entitlementClock.now();
  return Response.json(
    {
      pro: entitlementsFor(viewer?.billing, now).pro,
      layerLimit: project ? entitlementsFor(owner?.billing, now).limits.layers : FREE_LIMITS.layers,
    },
    { headers: { "Cache-Control": "private, no-store" } },
  );
});
