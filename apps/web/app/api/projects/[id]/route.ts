import { readJson, withRoute } from "@/lib/api/route";
import { deleteProject, getProject, purgeProject, updateProject } from "@/lib/projects/service";

type Params = { id: string };
const noStore = { "Cache-Control": "private, no-store" };

export const GET = withRoute<Params>({}, async ({ params, user }) =>
  Response.json({ project: await getProject(user!.id, params.id) }, { headers: noStore }),
);

/** PATCH: name, description, background, or canvas size (owner only). */
export const PATCH = withRoute<Params>({}, async ({ req, params, user }) => {
  const project = await updateProject(user!.id, params.id, await readJson(req));
  return Response.json({ project }, { headers: noStore });
});

/** DELETE: move to Recently deleted. With ?permanent=true, purge a project already there. */
export const DELETE = withRoute<Params>({}, async ({ req, params, user }) => {
  const permanent = new URL(req.url).searchParams.get("permanent") === "true";
  if (permanent) await purgeProject(user!.id, params.id);
  else await deleteProject(user!.id, params.id);
  return new Response(null, { status: 204 });
});
