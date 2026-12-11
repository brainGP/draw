import { readJson, withRoute } from "@/lib/api/route";
import { renameProject } from "@/lib/projects/service";

export const POST = withRoute<{ id: string }>({}, async ({ req, params, user }) => {
  const project = await renameProject(user!.id, params.id, await readJson(req));
  return Response.json({ project }, { headers: { "Cache-Control": "private, no-store" } });
});
