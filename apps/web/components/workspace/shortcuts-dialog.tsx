"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { RotateCcw } from "lucide-react";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Keys } from "@/components/ui/hint";
import {
  assignable,
  comboFromEvent,
  SHORTCUT_BY_ID,
  SHORTCUTS,
  shortcutStore,
  usedBy,
  type ShortcutDef,
  type ShortcutId,
} from "@/lib/drawing/shortcuts";
import { cn } from "@/lib/utils";
import { iconButtonClasses } from "@/components/ui/icon-button";

const GROUPS = ["Tools", "Edit", "Selection", "Brush & colour", "Layers & export", "View"] as const;

/**
 * Lists every workspace shortcut and lets the person change them: click a key, press the
 * new one (Escape cancels, Backspace clears). A key another action uses moves to the new
 * action, with a note saying so. Saved on this device.
 */
export function ShortcutsDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const bindings = useSyncExternalStore(
    shortcutStore.subscribe,
    shortcutStore.get,
    shortcutStore.getDefault,
  );
  const [editing, setEditing] = useState<ShortcutId | null>(null);
  const [note, setNote] = useState<string | null>(null);

  // While editing, the next key press becomes the shortcut. Captured before anything else
  // (the dialog's own Escape handling included), so nothing else reacts to it.
  useEffect(() => {
    if (!editing) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.key === "Escape") return setEditing(null);
      if (e.key === "Backspace" || e.key === "Delete") {
        shortcutStore.set(editing, "");
        setNote(`${SHORTCUT_BY_ID[editing].label} has no shortcut now.`);
        return setEditing(null);
      }
      const combo = comboFromEvent(e);
      if (!combo) return; // a lone modifier: wait for the key
      if (!assignable(combo)) {
        setNote("Space, Escape, Tab and Enter are kept for their usual jobs.");
        return;
      }
      const other = usedBy(combo, shortcutStore.get(), editing);
      shortcutStore.set(editing, combo);
      setNote(
        other ? `Moved from ${SHORTCUT_BY_ID[other].label}, which has no shortcut now.` : null,
      );
      setEditing(null);
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  }, [editing]);

  const anyCustom = SHORTCUTS.some((s) => shortcutStore.isCustom(s.id));

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setEditing(null);
        onOpenChange(o);
      }}
    >
      <DialogContent
        title="Keyboard shortcuts"
        description="Click a shortcut, then press the keys you want. Saved on this device."
        className="sm:max-w-2xl"
      >
        <div className="max-h-[min(64vh,600px)] overflow-y-auto px-6 pb-2 sm:px-8">
          <div className="gap-x-10 sm:columns-2" data-testid="shortcuts-list">
            {GROUPS.map((g) => (
              <section key={g} className="mb-4 break-inside-avoid">
                <h3 className="mb-1 text-[12px] font-bold tracking-wide text-dim uppercase">{g}</h3>
                <ul>
                  {SHORTCUTS.filter((s) => s.group === g).map((s) => (
                    <Row
                      key={s.id}
                      def={s}
                      combo={bindings[s.id][0] ?? ""}
                      editing={editing === s.id}
                      custom={shortcutStore.isCustom(s.id)}
                      onEdit={() => {
                        setNote(null);
                        setEditing(editing === s.id ? null : s.id);
                      }}
                    />
                  ))}
                </ul>
              </section>
            ))}
            <section className="mb-4 break-inside-avoid">
              <h3 className="mb-1 text-[12px] font-bold tracking-wide text-dim uppercase">
                Always
              </h3>
              <ul className="text-sm">
                <li className="flex h-9 items-center justify-between">
                  Hold to move the view <Keys combo="space" dark={false} />
                </li>
                <li className="flex h-9 items-center justify-between">
                  Cancel <Keys combo="esc" dark={false} />
                </li>
                <li className="flex h-9 items-center justify-between">
                  Hide or show the tools <Keys combo="tab" dark={false} />
                </li>
              </ul>
            </section>
          </div>
        </div>
        <div className="flex min-h-16 flex-wrap items-center justify-between gap-3 border-t border-midnight/10 px-6 py-3 sm:px-8">
          <p className="text-[13px] text-dim" role="status" aria-live="polite">
            {note ?? (editing ? "Press the new keys… (Esc cancels, Backspace clears)" : "")}
          </p>
          <button
            type="button"
            disabled={!anyCustom}
            onClick={() => {
              shortcutStore.reset();
              setNote("Back to the default shortcuts.");
            }}
            className="inline-flex h-10 items-center gap-2 rounded-full bg-daylight px-4 text-sm font-semibold transition-transform hover:bg-elev active:scale-95 disabled:opacity-40"
          >
            <RotateCcw size={15} aria-hidden /> Reset all
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function Row({
  def,
  combo,
  editing,
  custom,
  onEdit,
}: {
  def: ShortcutDef;
  combo: string;
  editing: boolean;
  custom: boolean;
  onEdit: () => void;
}) {
  return (
    <li className="flex h-9 items-center justify-between gap-3 text-sm">
      <span className="truncate">{def.label}</span>
      <span className="flex items-center gap-1">
        {custom && (
          <button
            type="button"
            onClick={() => shortcutStore.reset(def.id)}
            aria-label={`Reset ${def.label} to its default`}
            title="Reset to default"
            className={iconButtonClasses({ variant: "muted" })}
          >
            <RotateCcw size={13} aria-hidden />
          </button>
        )}
        <button
          type="button"
          onClick={onEdit}
          aria-label={`Change shortcut for ${def.label}`}
          data-testid={`shortcut-${def.id}`}
          className={cn(
            "flex h-8 min-w-12 items-center justify-center rounded-xl px-1.5 transition-[background-color,box-shadow]",
            editing
              ? "animate-pulse bg-sunshine ring-2 ring-midnight"
              : "hover:bg-daylight hover:ring-2 hover:ring-midnight/15",
          )}
        >
          {editing ? (
            <span className="px-1.5 text-[12px] font-bold">Press keys…</span>
          ) : combo ? (
            <Keys combo={combo} dark={false} />
          ) : (
            <span className="px-1.5 text-[12px] font-semibold text-dim">None</span>
          )}
        </button>
      </span>
    </li>
  );
}
