import { withRoute } from "@/lib/api/route";
import { getQuota } from "@/lib/projects/service";

export const GET = withRoute({}, async ({ user }) =>
  Response.json(await getQuota(user!.id), { headers: { "Cache-Control": "private, no-store" } }),
);
