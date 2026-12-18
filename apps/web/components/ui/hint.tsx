"use client";

import { Tooltip } from "radix-ui";
import { useSyncExternalStore, type ReactNode } from "react";
import { comboParts, shortcutStore, type ShortcutId } from "@/lib/drawing/shortcuts";

/** Wrap a group of hinted buttons (once per screen) so hints open quickly one after another. */
export function HintProvider({ children }: { children: ReactNode }) {
  return (
    <Tooltip.Provider delayDuration={350} skipDelayDuration={250}>
      {children}
    </Tooltip.Provider>
  );
}

/** Key caps for a combo, e.g. ⌘ ⇧ Z. */
export function Keys({ combo, dark = true }: { combo: string; dark?: boolean }) {
  return (
    <span className="inline-flex items-center gap-0.5">
      {comboParts(combo).map((p, i) => (
        <kbd
          key={i}
          className={
            dark
              ? "min-w-5 rounded-md bg-paper/15 px-1.5 py-0.5 text-center font-sans text-[11px] font-bold"
              : "min-w-6 rounded-lg border-b-2 border-midnight/15 bg-daylight px-1.5 py-0.5 text-center font-sans text-[12px] font-bold"
          }
        >
          {p}
        </kbd>
      ))}
    </span>
  );
}

/** The combo currently shown for an action ("" when it has none). */
export function useShortcut(id: ShortcutId | undefined): string {
  const b = useSyncExternalStore(
    shortcutStore.subscribe,
    shortcutStore.get,
    shortcutStore.getDefault,
  );
  return id ? (b[id][0] ?? "") : "";
}

/**
 * A quick dark hint on hover or keyboard focus: the label and, when the action has one, its
 * shortcut keys. Touch screens don't show it (no hover).
 */
export function Hint({
  label,
  shortcut,
  keys,
  side = "bottom",
  children,
}: {
  label: string;
  shortcut?: ShortcutId;
  /** Fixed keys to show when the action isn't one of the customisable shortcuts ("tab"). */
  keys?: string;
  side?: "top" | "bottom" | "left" | "right";
  children: ReactNode;
}) {
  const combo = useShortcut(shortcut) || keys || "";
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content
          side={side}
          sideOffset={8}
          collisionPadding={8}
          className="z-[70] flex origin-(--radix-tooltip-content-transform-origin) items-center gap-2 rounded-full bg-midnight py-1.5 pr-1.5 pl-3 text-[12px] font-semibold text-paper data-[state=closed]:animate-[pop-out_80ms_ease-in_both] data-[state=delayed-open]:animate-[pop-in_120ms_ease-out] data-[state=instant-open]:animate-[pop-in_120ms_ease-out]"
          style={combo ? undefined : { paddingRight: 12 }}
        >
          {label}
          {combo && <Keys combo={combo} />}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}
