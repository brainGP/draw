"use client";

import { AtSign, Check, MousePointer2, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState } from "react";
import { z } from "zod";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { FieldError, inputClasses, Label } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { apiFetch } from "@/lib/api/api-fetch";
import { ApiError } from "@/lib/api/errors";
import { useDebounced } from "@/lib/use-debounced";
import { normalizeUsername, USERNAME_MAX, usernameProblem } from "@/lib/users/username";
import { cn } from "@/lib/utils";
import { useMessages } from "@/lib/i18n/client";
import { format } from "@/lib/i18n/format";

const CheckResult = z.object({
  username: z.string(),
  available: z.boolean(),
  problem: z.string().nullable(),
});
const Saved = z.object({ username: z.string() });

type Result = z.infer<typeof CheckResult>;

/**
 * Pick or change the username: the name friends see on your cursor and canvas when you
 * draw together. Checks as you type (local rules at once, "is it free?" after a pause), and
 * shows the name the way it will appear in a room.
 *
 * `welcome` is the required first step after signing up: it can't be dismissed.
 */
export function UsernameDialog({
  open,
  onOpenChange,
  initial,
  welcome = false,
  onSaved,
}: {
  open: boolean;
  onOpenChange?: (open: boolean) => void;
  /** The current username, or a suggestion for a new account. */
  initial: string;
  welcome?: boolean;
  onSaved?: (username: string) => void;
}) {
  const t = useMessages().username;
  return (
    <Dialog open={open} onOpenChange={welcome ? undefined : onOpenChange}>
      <DialogContent
        dismissible={!welcome}
        title={welcome ? t.pickTitle : t.changeTitle}
        description={welcome ? t.pickText : t.changeText}
      >
        {/* Mounted only while open, so each opening starts from `initial`. */}
        {open && (
          <UsernameForm
            initial={initial}
            welcome={welcome}
            onSaved={(u) => {
              onSaved?.(u);
              onOpenChange?.(false);
            }}
            onCancel={welcome ? undefined : () => onOpenChange?.(false)}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function UsernameForm({
  initial,
  welcome,
  onSaved,
  onCancel,
}: {
  initial: string;
  welcome: boolean;
  onSaved: (username: string) => void;
  onCancel?: () => void;
}) {
  const router = useRouter();
  const ids = { input: useId(), status: useId() };
  const { username: t, common } = useMessages();
  const [value, setValue] = useState(initial);
  const [checked, setChecked] = useState<Result | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const name = normalizeUsername(value);
  const localProblem = name ? usernameProblem(name, t.problems) : null;
  const debounced = useDebounced(name, 350);
  const unchanged = !welcome && name === initial;

  useEffect(() => {
    if (!debounced || usernameProblem(debounced) || (!welcome && debounced === initial)) return;
    const ctrl = new AbortController();
    apiFetch(`/api/me/username?name=${encodeURIComponent(debounced)}`, {
      schema: CheckResult,
      signal: ctrl.signal,
      retries: 1,
    })
      .then(setChecked)
      .catch(() => {
        // No hint is fine: saving checks again and says what's wrong.
      });
    return () => ctrl.abort();
  }, [debounced, initial, welcome]);

  const result = checked?.username === name ? checked : null;
  const status: { tone: "idle" | "busy" | "ok" | "bad"; text: string } = !name
    ? { tone: "idle", text: t.rules }
    : localProblem
      ? { tone: "bad", text: localProblem }
      : unchanged
        ? { tone: "idle", text: t.current }
        : saveError
          ? { tone: "bad", text: saveError }
          : !result
            ? { tone: "busy", text: t.checking }
            : result.available
              ? { tone: "ok", text: format(t.available, { name }) }
              : { tone: "bad", text: t.taken };

  const canSave = !!name && !localProblem && !unchanged && result?.available !== false && !saving;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!canSave) return;
    setSaving(true);
    setSaveError(null);
    try {
      const { username } = await apiFetch("/api/me/username", {
        schema: Saved,
        method: "PUT",
        body: { username: name },
      });
      onSaved(username);
      router.refresh();
    } catch (err) {
      setSaveError(err instanceof ApiError ? err.message : t.saveFailed);
      setSaving(false);
    }
  }

  return (
    <form onSubmit={save} noValidate data-testid="username-form">
      <Label htmlFor={ids.input}>{t.label}</Label>
      <div className="relative">
        <AtSign
          size={18}
          aria-hidden
          className="pointer-events-none absolute top-1/2 left-4 -translate-y-1/2 text-dim"
        />
        <input
          id={ids.input}
          name="username"
          value={value}
          onChange={(e) => {
            setValue(e.target.value.toLowerCase().replace(/\s+/g, ""));
            setSaveError(null);
          }}
          maxLength={USERNAME_MAX + 1}
          autoComplete="username"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          autoFocus
          aria-invalid={status.tone === "bad"}
          aria-describedby={ids.status}
          className={cn(inputClasses, "pr-12 pl-11 font-semibold")}
        />
        <span className="absolute top-1/2 right-4 flex -translate-y-1/2 items-center" aria-hidden>
          {status.tone === "busy" && <Spinner size={18} className="text-dim" />}
          {status.tone === "ok" && (
            <Check key={name} size={20} className="pop-in text-[#1f8a4c]" strokeWidth={3} />
          )}
          {status.tone === "bad" && <X key={name} size={20} className="pop-in text-danger" />}
        </span>
      </div>
      {status.tone === "bad" ? (
        <FieldError id={ids.status}>{status.text}</FieldError>
      ) : (
        <p
          id={ids.status}
          aria-live="polite"
          className={cn(
            "mt-1.5 text-[13px]",
            status.tone === "ok" ? "font-semibold text-[#1f8a4c]" : "text-dim",
          )}
        >
          {status.text}
        </p>
      )}

      <NamePreview name={name && !localProblem ? name : t.previewYou} />

      <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        {onCancel && (
          <Button variant="ghost" onClick={onCancel}>
            {common.cancel}
          </Button>
        )}
        <Button type="submit" aria-disabled={!canSave} className={cn(!canSave && "opacity-50")}>
          {saving && <Spinner size={18} />}
          {welcome ? t.letsDraw : t.save}
        </Button>
      </div>
    </form>
  );
}

/** The name as it appears next to your cursor in a room. */
function NamePreview({ name }: { name: string }) {
  const t = useMessages().username;
  return (
    <div className="mt-5 rounded-panel bg-daylight p-4">
      <p className="text-[13px] font-semibold text-dim">{t.preview}</p>
      <div className="relative mt-3 h-12">
        <MousePointer2
          size={22}
          aria-hidden
          className="absolute top-0 left-2 fill-bubblegum text-midnight"
          strokeWidth={1.5}
        />
        <span
          key={name}
          data-testid="username-preview"
          className="settle-in absolute top-5 left-7 max-w-[calc(100%-2rem)] truncate rounded-full bg-bubblegum px-3 py-1 text-sm font-bold text-midnight"
        >
          {name}
        </span>
      </div>
    </div>
  );
}
