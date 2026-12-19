import type { Metadata } from "next";
import Link from "@/components/i18n/link";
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
import { LanguageSwitcher } from "@/components/i18n/language-switcher";
import { isLocale } from "@/lib/i18n/config";
import { MESSAGES, type Messages } from "@/lib/i18n/messages";
import { localizePath } from "@/lib/i18n/paths";
import { rich } from "@/lib/i18n/rich";
import { getMessages } from "@/lib/i18n/server";

export async function generateMetadata({
  params,
}: PageProps<"/[locale]/login">): Promise<Metadata> {
  const { locale } = await params;
  if (!isLocale(locale)) return {};
  return {
    title: MESSAGES[locale].login.title,
    alternates: { canonical: localizePath("/login", locale) },
    robots: { index: false, follow: false },
  };
}

/** Auth.js error codes → user-facing messages (redirected here via pages.error). */
// AccessDenied: no confirmed email. OAuthAccountNotLinked: accounts are never merged by email
// automatically (someone else could own that inbox on the other service); the fix is to sign
// in the usual way and connect it in Profile. Configuration: Auth.js reports most server-side
// failures (incl. expired/mismatched OAuth state) this way, so the message mustn't blame the
// setup alone.
const KNOWN_ERRORS = [
  "AccessDenied",
  "OAuthAccountNotLinked",
  "TooManyAttempts",
  "Configuration",
  "Verification",
] as const;

function errorMessage(t: Messages, code: string): string {
  const known = KNOWN_ERRORS.find((k) => k === code);
  return known ? t.login.errors[known] : t.login.errors.default;
}

export default async function LoginPage({ searchParams }: PageProps<"/[locale]/login">) {
  const t = await getMessages();
  const link = "font-semibold underline underline-offset-2";
  return (
    <PageTransition>
      <main className="relative flex flex-1 flex-col items-center justify-center overflow-hidden bg-bubblegum px-4 pt-20 pb-12">
        <BackHome className="absolute top-4 left-4 z-10 sm:top-6 sm:left-6" />
        <LanguageSwitcher
          compact
          className="absolute top-6 right-5 z-10 text-sm sm:top-8 sm:right-8"
        />
        <StrokeMotif className="pointer-events-none absolute -top-16 -left-40 w-[720px] rotate-180 opacity-70" />
        <StrokeMotif className="pointer-events-none absolute -right-40 -bottom-20 w-[720px] opacity-70" />
        <div className={cardClasses({ className: "relative w-full max-w-md p-8 sm:p-10" })}>
          <Brand />
          <h1 className={headingClasses("page", "mt-8 text-5xl leading-none sm:text-5xl")}>
            {t.login.heading}
          </h1>
          <p className="mt-3 text-lg font-medium text-dim">{t.login.lead}</p>
          <Suspense fallback={<div className="mt-8 h-14" aria-hidden />}>
            <LoginForm searchParams={searchParams} />
          </Suspense>
          <p className="mt-6 text-[13px] text-dim">
            {rich(t.login.agree, {
              terms: (c) => (
                <Link href="/terms" className={link}>
                  {c}
                </Link>
              ),
              privacy: (c) => (
                <Link href="/privacy" className={link}>
                  {c}
                </Link>
              ),
            })}
          </p>
        </div>
      </main>
    </PageTransition>
  );
}

async function LoginForm({ searchParams }: Pick<PageProps<"/[locale]/login">, "searchParams">) {
  const [params, t] = await Promise.all([searchParams, getMessages()]);
  const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const callbackUrl = safeCallbackPath(first(params.callbackUrl));
  const errorCode = first(params.error);

  // Already signed in (valid session): skip the form.
  if (await getCurrentUser()) redirect(callbackUrl);

  return (
    <>
      {errorCode && (
        <p role="alert" className="mt-6 rounded-2xl bg-tangerine/20 p-4 text-sm font-medium">
          {errorMessage(t, errorCode)}
        </p>
      )}
      <SignInButtons providers={enabledProviders()} callbackUrl={callbackUrl} />
    </>
  );
}
