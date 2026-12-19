"use client";

import { useEffect, useState, useTransition } from "react";
import { signOutAction } from "@/app/actions/auth";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { clearLocalDrawings, listLocalDrawings, unsentCanvasCount } from "@/lib/drawing/local-data";
import { useLocale, useMessages } from "@/lib/i18n/client";
import { format, plural } from "@/lib/i18n/format";

/**
 * Sign-out with an honest choice about the artwork on this device. Drawings are saved to the
 * account too, so removing this browser's copies loses nothing, unless some changes haven't
 * reached the server yet (offline): then the dialog says so. Keeping them leaves them readable
 * by whoever uses this browser next. The user decides.
 */
export function SignOutDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useMessages();
  const locale = useLocale();
  const [count, setCount] = useState<number | null>(null);
  const [unsent, setUnsent] = useState(0);
  const [pending, start] = useTransition();
  useEffect(() => {
    if (!open) return;
    void listLocalDrawings().then((n) => {
      setCount(n ? n.length : null);
      setUnsent(unsentCanvasCount());
    });
  }, [open]);
  const signOut = (clear: boolean) =>
    start(async () => {
      if (clear) await clearLocalDrawings();
      await signOutAction();
    });
  const what = count === null ? t.signOut.whatUnknown : plural(locale, t.signOut.whatCount, count);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={t.signOut.title}
        description={
          unsent > 0
            ? plural(locale, t.signOut.unsent, unsent, { what })
            : format(t.signOut.saved, { what })
        }
      >
        <div className="mt-6 flex flex-col gap-3">
          <Button type="button" onClick={() => signOut(false)} disabled={pending}>
            {t.signOut.keep}
          </Button>
          <Button type="button" variant="danger" onClick={() => signOut(true)} disabled={pending}>
            {t.signOut.remove}
          </Button>
          <DialogClose asChild>
            <Button type="button" variant="ghost" disabled={pending}>
              {t.common.cancel}
            </Button>
          </DialogClose>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * A real sign-out form (works without JavaScript, and keeps local drawings then); with
 * JavaScript the click opens the dialog above instead.
 */
export function SignOutButton({ variant = "secondary" }: { variant?: "secondary" | "ghost" }) {
  const t = useMessages();
  const [open, setOpen] = useState(false);
  return (
    <>
      <form action={signOutAction}>
        <Button
          type="submit"
          variant={variant}
          onClick={(e) => {
            e.preventDefault();
            setOpen(true);
          }}
        >
          {t.common.signOut}
        </Button>
      </form>
      <SignOutDialog open={open} onOpenChange={setOpen} />
    </>
  );
}
