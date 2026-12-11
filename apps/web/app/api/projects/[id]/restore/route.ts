import { withRoute } from "@/lib/api/route";
import { restoreProject } from "@/lib/projects/service";

export const POST = withRoute<{ id: string }>({}, async ({ params, user }) =>
  Response.json(
    { project: await restoreProject(user!.id, params.id) },
    { headers: { "Cache-Control": "private, no-store" } },
  ),
);
