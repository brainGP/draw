"use client";

import { Loader2 } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { useFormStatus } from "react-dom";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * "Continue with Google" with feedback: from the click until the browser has left for Google
 * (the server action, then the redirect) it says so and can't be pressed twice. Coming back
 * with the browser's Back button (page restored from the back/forward cache) resets it.
 */
export function GoogleSignInButton({ icon }: { icon: ReactNode }) {
  const { pending } = useFormStatus();
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    const reset = (e: PageTransitionEvent) => {
      if (e.persisted) setLeaving(false);
    };
    window.addEventListener("pageshow", reset);
    return () => window.removeEventListener("pageshow", reset);
  }, []);
  const busy = pending || leaving;
  return (
    <Button
      type="submit"
      size="lg"
      className={cn("w-full", busy && "pointer-events-none opacity-80")}
      // Not `disabled`: disabling the button during its own click cancels the submit.
      aria-disabled={busy}
      aria-busy={busy}
      onClick={(e) => {
        // One submit only. Stays busy after the action returns, while Google's page loads.
        if (busy) e.preventDefault();
        else setLeaving(true);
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
  );
}
