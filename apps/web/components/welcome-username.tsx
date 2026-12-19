"use client";

import { useState } from "react";
import { UsernameDialog } from "./username-dialog";
import { useToast } from "./ui/toast";
import { useMessages } from "@/lib/i18n/client";
import { format } from "@/lib/i18n/format";

/** The required "Pick your username" step (see UsernameGate). */
export function WelcomeUsername({ suggestion }: { suggestion: string }) {
  const [open, setOpen] = useState(true);
  const toast = useToast();
  const t = useMessages().username;
  return (
    <UsernameDialog
      welcome
      open={open}
      onOpenChange={setOpen}
      initial={suggestion}
      onSaved={(u) => toast.success(format(t.welcomeSaved, { name: u }))}
    />
  );
}
