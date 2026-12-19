import "server-only";
import { cache } from "react";
import { connection } from "next/server";
import { auth } from "@admin/auth";

/** Separate Auth.js instance and host-only cookie: a public-site cookie is not an admin login. */
export const getCurrentAdminUser = cache(async () => {
  await connection();
  const session = await auth();
  return session?.user?.id ? { id: session.user.id } : null;
});
