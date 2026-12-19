"use client";

import { Pencil } from "lucide-react";
import { useState } from "react";
import { UsernameDialog } from "@/components/username-dialog";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { useMessages } from "@/lib/i18n/client";
import { format } from "@/lib/i18n/format";

/** Profile's username row: the name and an Edit button that opens the username dialog. */
export function UsernameSetting({ username }: { username: string | null }) {
  const [open, setOpen] = useState(false);
  const toast = useToast();
  const t = useMessages().username;
  return (
    <div className="flex min-w-0 items-center gap-3">
      <span className="min-w-0 truncate font-semibold" data-testid="profile-username">
        {username ? `@${username}` : t.notPicked}
      </span>
      <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>
        <Pencil size={14} aria-hidden /> {username ? t.edit : t.pick}
      </Button>
      <UsernameDialog
        open={open}
        onOpenChange={setOpen}
        initial={username ?? ""}
        onSaved={(u) => toast.success(format(t.saved, { name: u }))}
      />
    </div>
  );
}
