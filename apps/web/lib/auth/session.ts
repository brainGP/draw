import "server-only";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { cache } from "react";
import { auth } from "@/auth";
import { safeCallbackPath } from "@/lib/auth/redirects";

/** The narrow user shape that leaves the data-access layer. */
export type CurrentUser = {
  id: string;
  name: string | null;
  email: string;
  image: string | null;
  /** Null until the person picks one (the prompt appears right after sign-in). */
  username: string | null;
};

/**
 * Reads the database session for this request (deduplicated per render).
 * Returns null when signed out or the session is expired/revoked.
 */
export const getCurrentUser = cache(async (): Promise<CurrentUser | null> => {
  // Session reads are request-time work: never part of a prerendered shell.
  await connection();
  const session = await auth();
  const u = session?.user;
  if (!u?.id || !u.email) return null;
  return {
    id: u.id,
    name: u.name ?? null,
    email: u.email,
    image: u.image ?? null,
    username: u.username ?? null,
  };
});

/** For protected Server Components: returns the user or redirects to /login. */
export async function requireUser(returnTo: string = "/canvas"): Promise<CurrentUser> {
  const user = await getCurrentUser();
  if (!user) {
    redirect(`/login?callbackUrl=${encodeURIComponent(safeCallbackPath(returnTo))}`);
  }
  return user;
}
