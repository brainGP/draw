"use server";

import { headers } from "next/headers";
import { signIn, signOut } from "@/auth";
import { signInLimiter } from "@/lib/api/rate-limit";
import { clientIp } from "@/lib/api/client-ip";
import { enabledProviders, isSignInProvider } from "@/lib/auth/providers";
import { safeCallbackPath } from "@/lib/auth/redirects";

/**
 * Starts sign-in with the provider named in the form (Google, Facebook or Apple) and
 * returns the address to go to (the provider's consent page, or this app's login page with
 * an error). The browser navigates there itself: a server-action redirect to another origin
 * makes Next.js try to fetch it as an RSC payload first, which fails (CORS) before falling
 * back to a normal navigation. Auth.js still sets its state, PKCE and nonce cookies here.
 *
 * Signed in already, the same call connects the provider to the current account (Profile).
 */
export async function startSignIn(
  _prev: { url: string } | null,
  formData: FormData,
): Promise<{ url: string }> {
  const provider = formData.get("provider");
  const callbackUrl = safeCallbackPath(formData.get("callbackUrl")?.toString());
  if (!isSignInProvider(provider) || !enabledProviders().includes(provider)) {
    return { url: "/login?error=Configuration" };
  }
  try {
    signInLimiter.check(clientIp(await headers()));
  } catch {
    return { url: "/login?error=TooManyAttempts" };
  }
  try {
    const url = await signIn(provider, { redirectTo: callbackUrl, redirect: false });
    return { url };
  } catch (err) {
    console.error(
      `[auth] couldn't start ${provider} sign-in`,
      err instanceof Error ? err.name : err,
    );
    return { url: "/login?error=Configuration" };
  }
}

export async function signOutAction() {
  await signOut({ redirectTo: "/" });
}
