import { readJson, withRoute } from "@/lib/api/route";
import { projectCreateLimiter } from "@/lib/api/rate-limit";
import { createProject, listProjects } from "@/lib/projects/service";

const noStore = { "Cache-Control": "private, no-store" };

/** GET /api/projects?q=&sort=updated|name|created&scope=all|owned|shared|trash&limit=&cursor= */
export const GET = withRoute({}, async ({ req, user }) => {
  const params = Object.fromEntries(new URL(req.url).searchParams);
  return Response.json(await listProjects(user!.id, params), { headers: noStore });
});

/** POST /api/projects: create a canvas (enforces the per-user limit). */
export const POST = withRoute({}, async ({ req, user }) => {
  projectCreateLimiter.check(user!.id);
  const project = await createProject(user!.id, await readJson(req));
  return Response.json({ project }, { status: 201, headers: noStore });
});
