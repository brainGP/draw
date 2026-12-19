"use client";

import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { FieldError, Input, Label } from "@/components/ui/field";
import { NAME_MAX } from "@/lib/projects/constants";
import { projectName, type ProjectDTO } from "@/lib/projects/schemas";
import { Spinner } from "@/components/ui/spinner";
import { useMessages } from "@/lib/i18n/client";
import { format } from "@/lib/i18n/format";
import type { Messages } from "@/lib/i18n/messages";

/** Why a name is refused, in the reader's language (the schema's own messages are English). */
export function nameError(name: string, t: Messages["projects"]): string | null {
  if (projectName.safeParse(name).success) return null;
  const trimmed = name.trim();
  if (!trimmed) return t.nameRequired;
  if (trimmed.length > NAME_MAX) return format(t.nameTooLong, { max: NAME_MAX });
  return t.nameInvalid;
}

export function RenameDialog({
  project,
  onClose,
  onRename,
}: {
  project: ProjectDTO | null;
  onClose: () => void;
  onRename: (id: string, name: string) => Promise<void>;
}) {
  const t = useMessages();
  return (
    <Dialog open={Boolean(project)} onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={t.projects.renameTitle}>
        {project && (
          <RenameForm key={project.id} project={project} onClose={onClose} onRename={onRename} />
        )}
      </DialogContent>
    </Dialog>
  );
}

function RenameForm({
  project,
  onClose,
  onRename,
}: {
  project: ProjectDTO;
  onClose: () => void;
  onRename: (id: string, name: string) => Promise<void>;
}) {
  const id = useId();
  const t = useMessages();
  const [name, setName] = useState(project.name);
  const [busy, setBusy] = useState(false);
  const parsed = projectName.safeParse(name);
  const error = nameError(name, t.projects);
  const unchanged = parsed.success && parsed.data === project.name;

  return (
    <form
      noValidate
      onSubmit={async (e) => {
        e.preventDefault();
        if (!parsed.success || unchanged) return onClose();
        setBusy(true);
        try {
          await onRename(project.id, parsed.data);
          onClose();
        } finally {
          setBusy(false);
        }
      }}
      className="space-y-4"
    >
      <div>
        <Label htmlFor={id}>{t.projects.name}</Label>
        <Input
          id={id}
          value={name}
          maxLength={NAME_MAX}
          autoFocus
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => setName(e.target.value)}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? `${id}-e` : undefined}
        />
        <FieldError id={`${id}-e`}>{error}</FieldError>
      </div>
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="ghost" onClick={onClose}>
          {t.common.cancel}
        </Button>
        <Button type="submit" disabled={!parsed.success || busy}>
          {busy && <Spinner size={16} />}
          {t.common.save}
        </Button>
      </div>
    </form>
  );
}

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  danger,
  busy,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const t = useMessages();
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={title} description={description}>
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button type="button" variant="ghost" onClick={onClose} autoFocus>
            {t.common.cancel}
          </Button>
          <Button
            type="button"
            variant={danger ? "danger" : "primary"}
            disabled={busy}
            onClick={onConfirm}
          >
            {busy && <Spinner size={16} />}
            {confirmLabel}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
