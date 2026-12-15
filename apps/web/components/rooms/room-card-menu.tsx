"use client";

import { useId, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Copy, DoorOpen, Pencil, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { FieldError, Input, Label } from "@/components/ui/field";
import { useToast } from "@/components/ui/toast";
import {
  ActionsContextMenu,
  ActionsDropdown,
  type MenuEntry,
} from "@/components/canvases/project-items";
import { ConfirmDialog } from "@/components/canvases/project-dialogs";
import { ApiError } from "@/lib/api/errors";
import { roomKeys, roomsApi } from "@/lib/rooms/client";
import { formatRoomCode } from "@/lib/rooms/codes";
import { roomName, type RoomActionInput, type RoomDTO } from "@/lib/rooms/schemas";
import { Spinner } from "@/components/ui/spinner";

type Pending = "rename" | "close" | "leave" | null;

/**
 * Actions for one of your rooms, from its ⋯ button or a right-click (long-press on touch):
 * open, copy the code, and for the host rename (before it starts) and close; others can
 * leave before it starts.
 */
export function useRoomActions(room: RoomDTO, me: string | null) {
  const qc = useQueryClient();
  const toast = useToast();
  const [pending, setPending] = useState<Pending>(null);
  const [busy, setBusy] = useState(false);
  const isHost = me !== null && room.hostId === me;
  const waiting = room.status === "lobby";

  const act = async (body: RoomActionInput, done: string) => {
    setBusy(true);
    try {
      await roomsApi.act(room.id, body);
      await qc.invalidateQueries({ queryKey: roomKeys.mine() });
      toast.success(done);
      setPending(null);
      return true;
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "That didn't work. Try again.");
      return false;
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(formatRoomCode(room.code));
      toast.success("Room code copied");
    } catch {
      toast.error("Couldn't copy. The code is on the card.");
    }
  };

  const entries: MenuEntry[] = [
    {
      key: "open",
      label: waiting ? "Open" : "Rejoin",
      icon: ArrowRight,
      href: `/room/${room.code}`,
    },
    { key: "copy", label: "Copy code", icon: Copy, onSelect: () => void copy() },
  ];
  if (isHost && waiting)
    entries.push({
      key: "rename",
      label: "Rename",
      icon: Pencil,
      onSelect: () => setPending("rename"),
    });
  if (isHost)
    entries.push(
      { key: "sep", separator: true },
      {
        key: "close",
        label: "Close room",
        icon: XCircle,
        danger: true,
        onSelect: () => setPending("close"),
      },
    );
  else if (waiting)
    entries.push(
      { key: "sep", separator: true },
      {
        key: "leave",
        label: "Leave room",
        icon: DoorOpen,
        danger: true,
        onSelect: () => setPending("leave"),
      },
    );

  const dialogs = (
    <>
      <RoomRenameDialog
        room={pending === "rename" ? room : null}
        busy={busy}
        onClose={() => setPending(null)}
        onRename={(name) => act({ action: "settings", name }, "Room renamed")}
      />
      <ConfirmDialog
        open={pending === "close"}
        title={`Close “${room.name}”?`}
        description={
          waiting
            ? "Everyone in the waiting room is sent out and the code stops working."
            : "The game ends for everyone now. Finished drawings stay in each person's canvases."
        }
        confirmLabel="Close room"
        danger
        busy={busy}
        onConfirm={() => void act({ action: "end" }, "Room closed")}
        onClose={() => setPending(null)}
      />
      <ConfirmDialog
        open={pending === "leave"}
        title={`Leave “${room.name}”?`}
        description="You can join again with the code while the room is open."
        confirmLabel="Leave room"
        danger
        busy={busy}
        onConfirm={() => void act({ action: "leave" }, "You left the room")}
        onClose={() => setPending(null)}
      />
    </>
  );
  /** Opens the close confirmation (host only), as the menu's Close room does. */
  const askClose = isHost ? () => setPending("close") : null;
  return { entries, dialogs, askClose };
}

export function RoomMenuButton({ room, entries }: { room: RoomDTO; entries: MenuEntry[] }) {
  return (
    <ActionsDropdown
      label={`Actions for ${room.name}`}
      entries={entries}
      triggerClassName="bg-paper/0 hover:bg-elev"
    />
  );
}

export function RoomContextMenu({
  room,
  entries,
  children,
}: {
  room: RoomDTO;
  entries: MenuEntry[];
  children: React.ReactNode;
}) {
  return (
    <ActionsContextMenu label={`Actions for ${room.name}`} title={room.name} entries={entries}>
      {children}
    </ActionsContextMenu>
  );
}

function RoomRenameDialog({
  room,
  busy,
  onClose,
  onRename,
}: {
  room: RoomDTO | null;
  busy: boolean;
  onClose: () => void;
  onRename: (name: string) => Promise<boolean>;
}) {
  return (
    <Dialog open={Boolean(room)} onOpenChange={(o) => !o && onClose()}>
      <DialogContent title="Rename room">
        {room && (
          <RenameForm
            key={room.id}
            initial={room.name}
            busy={busy}
            onClose={onClose}
            onRename={onRename}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function RenameForm({
  initial,
  busy,
  onClose,
  onRename,
}: {
  initial: string;
  busy: boolean;
  onClose: () => void;
  onRename: (name: string) => Promise<boolean>;
}) {
  const id = useId();
  const [name, setName] = useState(initial);
  const parsed = roomName.safeParse(name);
  const error = parsed.success ? null : (parsed.error.issues[0]?.message ?? null);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (parsed.success && !busy) void onRename(parsed.data);
      }}
      className="space-y-4"
    >
      <div>
        <Label htmlFor={id}>Name</Label>
        <Input
          id={id}
          value={name}
          maxLength={60}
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
          Cancel
        </Button>
        <Button type="submit" disabled={!parsed.success || busy}>
          {busy && <Spinner size={16} />}
          Save
        </Button>
      </div>
    </form>
  );
}
