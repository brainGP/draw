"use client";

import { Loader2 } from "lucide-react";
import { useActionState, useEffect, type ReactNode } from "react";
import { startGoogleSignIn } from "@/app/actions/auth";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** Where sign-in may send the browser: Google's consent page, or back to this app. */
const GOOGLE_AUTH_ORIGIN = "https://accounts.google.com";

function safeDestination(url: string): string {
  try {
    const u = new URL(url, window.location.href);
    if (u.origin === GOOGLE_AUTH_ORIGIN || u.origin === window.location.origin) return u.href;
  } catch {
    // fall through
  }
  return "/login?error=Configuration";
}

/**
 * "Continue with Google". The server action prepares sign-in and returns Google's address;
 * the browser then goes there directly (see `startGoogleSignIn`). From the click until the
 * page has left it says "Opening Google…" and ignores further clicks.
 */
export function GoogleSignInForm({ callbackUrl, icon }: { callbackUrl: string; icon: ReactNode }) {
  const [state, formAction, pending] = useActionState(startGoogleSignIn, null);

  useEffect(() => {
    if (state?.url) window.location.assign(safeDestination(state.url));
  }, [state]);

  useEffect(() => {
    // Back from Google restores this page from the back/forward cache, still "busy": reload it.
    const onShow = (e: PageTransitionEvent) => {
      if (e.persisted) window.location.reload();
    };
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, []);

  const busy = pending || !!state?.url;
  return (
    <form action={formAction} className="mt-8">
      <input type="hidden" name="callbackUrl" value={callbackUrl} />
      <Button
        type="submit"
        size="lg"
        className={cn("w-full", busy && "pointer-events-none opacity-80")}
        // Not `disabled`: a disabled button can't submit, and it would drop keyboard focus.
        aria-disabled={busy}
        aria-busy={busy}
        onClick={(e) => {
          if (busy) e.preventDefault(); // one sign-in at a time
        }}
      >
        {busy ? (
          <Loader2 size={20} className="animate-spin" aria-hidden />
        ) : (
          <span className="flex size-7 items-center justify-center rounded-full bg-paper">
            {icon}
          </span>
        )}
        {busy ? "Opening Google…" : "Continue with Google"}
      </Button>
    </form>
  );
}
