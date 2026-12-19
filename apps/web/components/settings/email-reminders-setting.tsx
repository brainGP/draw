"use client";

import { useState } from "react";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";
import { useMessages } from "@/lib/i18n/client";
import { format } from "@/lib/i18n/format";

/** Profile's switch for emails about rooms going quiet (on unless turned off). */
export function EmailRemindersSetting({ on: initial }: { on: boolean }) {
  const [on, setOn] = useState(initial);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const t = useMessages().settings;
  const toggle = async () => {
    const next = !on;
    setBusy(true);
    setOn(next);
    try {
      const res = await fetch("/api/me/email-reminders", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ on: next }),
      });
      if (!res.ok) throw new Error(String(res.status));
      toast.success(next ? t.remindersOn : t.remindersOff);
    } catch {
      setOn(!next);
      toast.error(t.failed);
    } finally {
      setBusy(false);
    }
  };
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={t.remindersLabel}
      disabled={busy}
      onClick={() => void toggle()}
      data-testid="email-reminders"
      className="flex items-center gap-3 text-left disabled:opacity-60"
    >
      <span
        className={cn(
          "relative h-6 w-10 shrink-0 rounded-full transition-colors",
          on ? "bg-midnight" : "bg-elev",
        )}
      >
        <span
          className={cn(
            "absolute top-0.5 size-5 rounded-full bg-paper shadow transition-transform",
            on ? "translate-x-[18px]" : "translate-x-0.5",
          )}
        />
      </span>
      <span>{format(t.remindersState, { state: on ? t.on : t.off })}</span>
    </button>
  );
}
