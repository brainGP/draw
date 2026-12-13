import { z } from "zod";
import { usernameChangeLimiter, usernameCheckLimiter } from "@/lib/api/rate-limit";
import { withRoute } from "@/lib/api/route";
import { USERNAME_MAX } from "@/lib/users/username";
import { checkUsername, setUsername } from "@/lib/users/service";

const NO_STORE = { "Cache-Control": "private, no-store" };
const Name = z
  .string()
  .trim()
  .min(1, "Pick a username")
  .max(USERNAME_MAX + 1);

/** GET /api/me/username?name=anna → { username, available, problem } (live hint). */
export const GET = withRoute({ auth: true }, async ({ req, user }) => {
  usernameCheckLimiter.check(user!.id);
  const name = Name.parse(new URL(req.url).searchParams.get("name") ?? "");
  return Response.json(await checkUsername(user!.id, name), { headers: NO_STORE });
});

/** PUT /api/me/username { username } → { username }; 409 USERNAME_TAKEN when someone has it. */
export const PUT = withRoute(
  { auth: true, body: z.object({ username: Name }) },
  async ({ user, body }) => {
    usernameChangeLimiter.check(user!.id);
    const username = await setUsername(user!.id, body.username);
    return Response.json({ username }, { headers: NO_STORE });
  },
);
