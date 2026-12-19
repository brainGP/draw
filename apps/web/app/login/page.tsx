import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { Brand } from "@/components/brand";
import { StrokeMotif } from "@/components/stroke-motif";
import { BackHome } from "@/components/back-home";
import { SignInButtons } from "@/components/sign-in-buttons";
import { enabledProviders } from "@/lib/auth/providers";
import { safeCallbackPath } from "@/lib/auth/redirects";
import { getCurrentUser } from "@/lib/auth/session";
import { PageTransition } from "@/components/page-transition";
import { headingClasses } from "@/components/ui/typography";
import { cardClasses } from "@/components/ui/card";

export const metadata: Metadata = {
  title: "Sign in",
  alternates: { canonical: "/login" },
  robots: { index: false, follow: false },
};

/** Auth.js error codes → user-facing messages (redirected here via pages.error). */
const ERROR_MESSAGES: Record<string, string> = {
  AccessDenied:
    "That account can't sign in. Use one with a confirmed email address (Facebook accounts need an email too).",
  // Accounts are never merged by email automatically (someone else could own that inbox on
  // the other service). The fix is to sign in the usual way and connect it in Profile.
  OAuthAccountNotLinked:
    "You already have an account with this email. Sign in the way you did before, then connect this one in Profile.",
  TooManyAttempts: "Too many sign-in attempts. Wait a minute and try again.",
  // Auth.js reports most server-side failures (incl. expired/mismatched OAuth state) as
  // "Configuration", so the message must not blame the setup alone.
  Configuration:
    "Sign-in couldn't be completed. Please try again. If it keeps failing, contact support.",
  Verification: "The sign-in link is no longer valid. Please try again.",
};
const DEFAULT_ERROR = "Sign-in failed. Please try again.";

export default function LoginPage({ searchParams }: PageProps<"/login">) {
  return (
    <PageTransition>
      <main className="relative flex flex-1 flex-col items-center justify-center overflow-hidden bg-bubblegum px-4 pt-20 pb-12">
        <BackHome className="absolute top-4 left-4 z-10 sm:top-6 sm:left-6" />
        <StrokeMotif className="pointer-events-none absolute -top-16 -left-40 w-[720px] rotate-180 opacity-70" />
        <StrokeMotif className="pointer-events-none absolute -right-40 -bottom-20 w-[720px] opacity-70" />
        <div className={cardClasses({ className: "relative w-full max-w-md p-8 sm:p-10" })}>
          <Brand />
          <h1 className={headingClasses("page", "mt-8 text-5xl leading-none sm:text-5xl")}>
            Hi there!
          </h1>
          <p className="mt-3 text-lg font-medium text-dim">
            Sign in and your canvases are waiting.
          </p>
          <Suspense fallback={<div className="mt-8 h-14" aria-hidden />}>
            <LoginForm searchParams={searchParams} />
          </Suspense>
          <p className="mt-6 text-[13px] text-dim">
            By continuing you agree to the{" "}
            <Link href="/terms" className="font-semibold underline underline-offset-2">
              Terms
            </Link>
            . We use your name, email and profile picture only to identify your account (
            <Link href="/privacy" className="font-semibold underline underline-offset-2">
              Privacy
            </Link>
            ).
          </p>
        </div>
      </main>
    </PageTransition>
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
      <SignInButtons providers={enabledProviders()} callbackUrl={callbackUrl} />
    </>
  );
}
