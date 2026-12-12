import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { signInWithGoogle } from "@/app/actions/auth";
import { Brand } from "@/components/brand";
import { StrokeMotif } from "@/components/stroke-motif";
import { Button } from "@/components/ui/button";
import { safeCallbackPath } from "@/lib/auth/redirects";
import { getCurrentUser } from "@/lib/auth/session";

export const metadata: Metadata = { title: "Sign in" };

/** Auth.js error codes → user-facing messages (redirected here via pages.error). */
const ERROR_MESSAGES: Record<string, string> = {
  AccessDenied: "That Google account can't sign in. Use an account with a verified email.",
  OAuthAccountNotLinked: "This email is already linked to a different sign-in method.",
  // Auth.js reports most server-side failures (incl. expired/mismatched OAuth state) as
  // "Configuration", so the message must not blame the setup alone.
  Configuration:
    "Sign-in couldn't be completed. Please try again. If it keeps failing, contact support.",
  Verification: "The sign-in link is no longer valid. Please try again.",
};
const DEFAULT_ERROR = "Sign-in failed. Please try again.";

export default function LoginPage({ searchParams }: PageProps<"/login">) {
  return (
    <main className="relative flex flex-1 items-center justify-center overflow-hidden bg-bubblegum px-4 py-12">
      <StrokeMotif className="pointer-events-none absolute -top-16 -left-40 w-[720px] rotate-180 opacity-70" />
      <StrokeMotif className="pointer-events-none absolute -right-40 -bottom-20 w-[720px] opacity-70" />
      <div className="relative w-full max-w-md rounded-[32px] bg-paper p-8 sm:p-10">
        <Brand />
        <h1 className="mt-8 text-5xl leading-none font-extrabold tracking-tight">Hi there!</h1>
        <p className="mt-3 text-lg font-medium text-dim">Sign in and your canvases are waiting.</p>
        <Suspense fallback={<div className="mt-6 h-12" aria-hidden />}>
          <LoginForm searchParams={searchParams} />
        </Suspense>
        <p className="mt-6 text-[13px] text-dim">
          We use your Google name, email and profile picture only to identify your account.
        </p>
      </div>
    </main>
  );
}

async function LoginForm({ searchParams }: Pick<PageProps<"/login">, "searchParams">) {
  const params = await searchParams;
  const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const callbackUrl = safeCallbackPath(first(params.callbackUrl));
  const errorCode = first(params.error);

  // Already signed in (valid session): skip the form.
  if (await getCurrentUser()) redirect(callbackUrl);

  return (
    <>
      {errorCode && (
        <p role="alert" className="mt-6 rounded-2xl bg-tangerine/20 p-4 text-sm font-medium">
          {ERROR_MESSAGES[errorCode] ?? DEFAULT_ERROR}
        </p>
      )}
      <form action={signInWithGoogle} className="mt-8">
        <input type="hidden" name="callbackUrl" value={callbackUrl} />
        <Button type="submit" size="lg" className="w-full">
          <span className="flex size-7 items-center justify-center rounded-full bg-paper">
            <GoogleMark />
          </span>
          Continue with Google
        </Button>
      </form>
    </>
  );
}

function GoogleMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
      <path
        fill="#FFC107"
        d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"
      />
      <path
        fill="#FF3D00"
        d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"
      />
      <path
        fill="#4CAF50"
        d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z"
      />
      <path
        fill="#1976D2"
        d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"
      />
    </svg>
  );
}
