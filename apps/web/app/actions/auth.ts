"use server";

import { redirect } from "next/navigation";
import { signIn, signOut } from "@/auth";
import { safeCallbackPath } from "@/lib/auth/redirects";
import { getCurrentUser } from "@/lib/auth/session";
import { connectDB } from "@/lib/db/connect";
import { Session } from "@/models/Session";

export async function signInWithGoogle(formData: FormData) {
  const callbackUrl = safeCallbackPath(formData.get("callbackUrl")?.toString());
  await signIn("google", { redirectTo: callbackUrl });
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
