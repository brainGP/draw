"use client";

import { Trash2 } from "lucide-react";
import { useId, useState } from "react";
import { z } from "zod";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { FieldError, Input, Label } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { apiFetch } from "@/lib/api/api-fetch";
import { ApiError } from "@/lib/api/errors";
import { clearLocalDrawings } from "@/lib/drawing/local-data";
import { deleteConfirmation } from "@/lib/users/username";
import { useMessages } from "@/lib/i18n/client";
import { rich } from "@/lib/i18n/rich";

/**
 * Profile's "Delete account": a dialog that lists what goes, asks to type the username (or
 * "delete"), then deletes everything (DELETE /api/me), clears this browser's copies and
 * goes home.
 */
export function DeleteAccount({ username }: { username: string | null }) {
  const [open, setOpen] = useState(false);
  const t = useMessages().deleteAccount;
  return (
    <>
      <Button variant="danger" onClick={() => setOpen(true)}>
        <Trash2 size={16} aria-hidden /> {t.button}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent title={t.title} description={t.text}>
          {open && <ConfirmForm username={username} onCancel={() => setOpen(false)} />}
        </DialogContent>
      </Dialog>
    </>
  );
}

function ConfirmForm({ username, onCancel }: { username: string | null; onCancel: () => void }) {
  const ids = { input: useId(), error: useId() };
  const word = deleteConfirmation(username);
  const { deleteAccount: t, common } = useMessages();
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ok = typed.trim().toLowerCase() === word;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!ok || busy) return;
    setBusy(true);
    setError(null);
    try {
      await apiFetch("/api/me", {
        schema: z.unknown(),
        method: "DELETE",
        body: { confirm: typed },
      });
      await clearLocalDrawings().catch(() => {});
      // A full navigation (not router.push) is intended: it drops all cached private data.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.assign("/");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t.failed);
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} noValidate data-testid="delete-account-form">
      <ul className="space-y-1.5 rounded-panel bg-danger/10 p-4 text-sm">
        <li>{t.canvases}</li>
        <li>{t.profile}</li>
        <li>{t.rooms}</li>
      </ul>
      <p className="mt-3 text-sm text-dim" data-testid="delete-account-pro">
        {t.pro}
      </p>
      <Label htmlFor={ids.input} className="mt-5">
        {rich(t.typeToConfirm, { word: () => <span className="font-mono">{word}</span> })}
      </Label>
      <Input
        id={ids.input}
        value={typed}
        onChange={(e) => setTyped(e.target.value)}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        aria-invalid={!!error}
        aria-describedby={error ? ids.error : undefined}
      />
      <FieldError id={ids.error}>{error}</FieldError>
      <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button variant="ghost" onClick={onCancel}>
          {common.cancel}
        </Button>
        <Button type="submit" variant="danger" disabled={!ok || busy}>
          {busy && <Spinner size={18} />}
          {t.confirm}
        </Button>
      </div>
    </form>
  );
}
