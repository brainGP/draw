import { readJson, withRoute } from "@/lib/api/route";
import { duplicateProject } from "@/lib/projects/service";

export const POST = withRoute<{ id: string }>({}, async ({ req, params, user }) => {
  const hasBody = req.headers.get("content-type")?.includes("application/json");
  const body = hasBody ? await readJson(req) : undefined;
  const project = await duplicateProject(user!.id, params.id, body);
  return Response.json(
    { project },
    { status: 201, headers: { "Cache-Control": "private, no-store" } },
  );
});
