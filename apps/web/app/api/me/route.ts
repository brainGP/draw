import { withRoute } from "@/lib/api/route";

/** The signed-in user's public profile (401 when signed out). */
export const GET = withRoute({ auth: true }, async ({ user }) => {
  return Response.json({ user }, { headers: { "Cache-Control": "private, no-store" } });
});
