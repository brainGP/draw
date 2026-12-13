import { z } from "zod";
import { ApiError } from "@/lib/api/errors";
import { accountDeleteLimiter } from "@/lib/api/rate-limit";
import { withRoute } from "@/lib/api/route";
import { SESSION_COOKIES } from "@/lib/auth/redirects";
import { deleteAccount } from "@/lib/users/delete-account";
import { deleteConfirmation } from "@/lib/users/username";

const NO_STORE = { "Cache-Control": "private, no-store" };

/** The signed-in user's public profile (401 when signed out). */
export const GET = withRoute({ auth: true }, async ({ user }) => {
  return Response.json({ user }, { headers: NO_STORE });
});

/**
 * DELETE /api/me { confirm } → 204: deletes the account and everything that's theirs
 * (lib/users/delete-account.ts). `confirm` must be what the dialog asks to type (the
 * username, or "delete" before one is picked), so a stray request can't do it.
 */
export const DELETE = withRoute(
  { auth: true, body: z.object({ confirm: z.string().max(40) }) },
  async ({ user, body }) => {
    accountDeleteLimiter.check(user!.id);
    if (body.confirm.trim().toLowerCase() !== deleteConfirmation(user!.username)) {
      throw ApiError.badRequest("Type the confirmation exactly as shown");
    }
    await deleteAccount(user!.id);
    // The session row is gone already; also drop the cookie so the browser forgets it.
    const headers = new Headers(NO_STORE);
    for (const name of SESSION_COOKIES) {
      headers.append(
        "Set-Cookie",
        `${name}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${name.startsWith("__Secure-") ? "; Secure" : ""}`,
      );
    }
    return new Response(null, { status: 204, headers });
  },
);
