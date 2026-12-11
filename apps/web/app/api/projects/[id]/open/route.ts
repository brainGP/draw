import { withRoute } from "@/lib/api/route";
import { markOpened } from "@/lib/projects/service";

/** Records an open (for "Recent"). Called by the workspace on mount, not on prefetch. */
export const POST = withRoute<{ id: string }>({}, async ({ params, user }) => {
  await markOpened(user!.id, params.id);
  return new Response(null, { status: 204 });
});
