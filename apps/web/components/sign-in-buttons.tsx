"use client";

import { useActionState, useEffect, type ReactNode } from "react";
import { startSignIn } from "@/app/actions/auth";
import { Button } from "@/components/ui/button";
import { AppleMark, FacebookMark, GoogleMark } from "@/components/provider-marks";
import { Spinner } from "@/components/ui/spinner";
import { PROVIDER_LABEL, PROVIDER_ORIGINS, type SignInProvider } from "@/lib/auth/providers";
import { cn } from "@/lib/utils";
import { useMessages } from "@/lib/i18n/client";
import { format } from "@/lib/i18n/format";

const MARK: Record<SignInProvider, ReactNode> = {
  google: <GoogleMark />,
  facebook: <FacebookMark />,
  apple: <AppleMark />,
};

/** Where sign-in may send the browser: the provider's consent page, or back to this app. */
function safeDestination(url: string, provider: SignInProvider): string {
  try {
    const u = new URL(url, window.location.href);
    if (u.origin === window.location.origin || PROVIDER_ORIGINS[provider].includes(u.origin)) {
      return u.href;
    }
  } catch {
    // fall through
  }
  return "/login?error=Configuration";
}

/**
 * "Continue with Google / Facebook / Apple": one button per provider this deployment has
 * keys for. The first is the main (Midnight) button, the rest are secondary. With
 * `verb="connect"` (Profile) the same flow links another provider to the signed-in account.
 */
export function SignInButtons({
  providers,
  callbackUrl,
  verb = "continueWith",
  className,
}: {
  providers: readonly SignInProvider[];
  callbackUrl: string;
  verb?: "continueWith" | "connect";
  className?: string;
}) {
  useEffect(() => {
    // Back from the provider restores this page from the back/forward cache, still "busy".
    const onShow = (e: PageTransitionEvent) => {
      if (e.persisted) window.location.reload();
    };
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, []);

  return (
    <div className={cn("mt-8 flex flex-col gap-3", className)}>
      {providers.map((p, i) => (
        <ProviderButton
          key={p}
          provider={p}
          callbackUrl={callbackUrl}
          verb={verb}
          primary={i === 0}
        />
      ))}
    </div>
  );
}

function ProviderButton({
  provider,
  callbackUrl,
  verb,
  primary,
}: {
  provider: SignInProvider;
  callbackUrl: string;
  verb: "continueWith" | "connect";
  primary: boolean;
}) {
  const t = useMessages();
  const [state, formAction, pending] = useActionState(startSignIn, null);

  useEffect(() => {
    if (state?.url) window.location.assign(safeDestination(state.url, provider));
  }, [state, provider]);

  const busy = pending || !!state?.url;
  const label = PROVIDER_LABEL[provider];
  return (
    <form action={formAction}>
      <input type="hidden" name="provider" value={provider} />
      <input type="hidden" name="callbackUrl" value={callbackUrl} />
      <Button
        type="submit"
        size="lg"
        variant={primary ? "primary" : "secondary"}
        className={cn("w-full", busy && "pointer-events-none opacity-80")}
        // Not `disabled`: a disabled button can't submit, and it would drop keyboard focus.
        aria-disabled={busy}
        aria-busy={busy}
        data-provider={provider}
        onClick={(e) => {
          if (busy) e.preventDefault(); // one sign-in at a time
        }}
      >
        {busy ? (
          <Spinner size={20} />
        ) : (
          <span className="flex size-7 items-center justify-center rounded-full bg-paper text-midnight">
            {MARK[provider]}
          </span>
        )}
        {format(busy ? t.login.opening : t.login[verb], { provider: label })}
      </Button>
    </form>
  );
}
