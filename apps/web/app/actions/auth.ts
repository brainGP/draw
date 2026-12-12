"use server";

import { redirect } from "next/navigation";
import { signIn, signOut } from "@/auth";
import { safeCallbackPath } from "@/lib/auth/redirects";
import { getCurrentUser } from "@/lib/auth/session";
import { connectDB } from "@/lib/db/connect";
import { Session } from "@/models/Session";

/**
 * Starts Google sign-in and returns the address to go to (Google's consent page, or this
 * app's login page with an error). The browser navigates there itself: a server-action
 * redirect to another origin makes Next.js try to fetch it as an RSC payload first, which
 * fails (CORS) before falling back to a normal navigation. Auth.js still sets its state and
 * PKCE cookies here.
 */
export async function startGoogleSignIn(
  _prev: { url: string } | null,
  formData: FormData,
): Promise<{ url: string }> {
  const callbackUrl = safeCallbackPath(formData.get("callbackUrl")?.toString());
  try {
    const url = await signIn("google", { redirectTo: callbackUrl, redirect: false });
    return { url };
  } catch (err) {
    console.error("[auth] couldn't start Google sign-in", err instanceof Error ? err.name : err);
    return { url: "/login?error=Configuration" };
  }
}

export async function signOutAction() {
  await signOut({ redirectTo: "/" });
}

/** Revokes every session of the current user (all devices), then signs out here. */
export async function signOutEverywhereAction() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  await connectDB();
  await Session.deleteMany({ userId: user.id });
  // The current session row is already gone; this clears the cookie.
  await signOut({ redirectTo: "/" });
}
