"use client";

import { useState } from "react";
import { UsernameDialog } from "./username-dialog";
import { useToast } from "./ui/toast";

/** The required "Pick your username" step (see UsernameGate). */
export function WelcomeUsername({ suggestion }: { suggestion: string }) {
  const [open, setOpen] = useState(true);
  const toast = useToast();
  return (
    <UsernameDialog
      welcome
      open={open}
      onOpenChange={setOpen}
      initial={suggestion}
      onSaved={(u) => toast.success(`Hi @${u}! You're all set.`)}
    />
  );
}
