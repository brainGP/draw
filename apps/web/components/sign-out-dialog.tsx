"use client";

import { useEffect, useState, useTransition } from "react";
import { signOutAction } from "@/app/actions/auth";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { clearLocalDrawings, listLocalDrawings, unsentCanvasCount } from "@/lib/drawing/local-data";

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
  const what =
    count === null
      ? "Drawings you made in this browser"
      : count === 1
        ? "1 drawing saved in this browser"
        : `${count} drawings saved in this browser`;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title="Sign out"
        description={
          unsent > 0
            ? `${what} are saved to your account, but ${unsent === 1 ? "1 canvas has" : `${unsent} canvases have`} changes that haven't gone online yet. Removing them here would lose those changes.`
            : `${what} are also saved to your account. Remove the copies here if other people use this device.`
        }
      >
        <div className="mt-6 flex flex-col gap-3">
          <Button type="button" onClick={() => signOut(false)} disabled={pending}>
            Sign out and keep drawings here
          </Button>
          <Button type="button" variant="danger" onClick={() => signOut(true)} disabled={pending}>
            Sign out and remove the copies on this device
          </Button>
          <DialogClose asChild>
            <Button type="button" variant="ghost" disabled={pending}>
              Cancel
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
          Sign out
        </Button>
      </form>
      <SignOutDialog open={open} onOpenChange={setOpen} />
    </>
  );
}
