import { readJson, withRoute } from "@/lib/api/route";
import { projectCreateLimiter } from "@/lib/api/rate-limit";
import { duplicateProject } from "@/lib/projects/service";
import { canvasCopier } from "@/lib/sync/service";

export const POST = withRoute<{ id: string }>({}, async ({ req, params, user }) => {
  projectCreateLimiter.check(user!.id);
  const hasBody = req.headers.get("content-type")?.includes("application/json");
  const body = hasBody ? await readJson(req) : undefined;
  const project = await duplicateProject(user!.id, params.id, body, canvasCopier);
  return Response.json(
    { project },
    { status: 201, headers: { "Cache-Control": "private, no-store" } },
  );
});
