"use client";

import { X } from "lucide-react";
import { Dialog as D } from "radix-ui";
import { createContext, useContext, useState, type ComponentProps, type ReactNode } from "react";
import { sheetDrag } from "./bottom-sheet";
import { nextHeld } from "@/lib/ui/held";
import { cn } from "@/lib/utils";
import { iconButtonClasses } from "./icon-button";
import { headingClasses, textClasses } from "./typography";

/** Whether the dialog is open (undefined when the dialog keeps its own state). */
const OpenContext = createContext<boolean | undefined>(undefined);

export function Dialog({ open, ...props }: ComponentProps<typeof D.Root>) {
  return (
    <OpenContext value={open}>
      <D.Root open={open} {...props} />
    </OpenContext>
  );
}

/**
 * What a dialog shows while it animates closed: the title, description and body it had when
 * it was last open. Callers often drop the body (or its subject) the moment they close it,
 * as in `{open && <Form />}` or `project={null}`; without this the sheet would shrink to its
 * bare heading, or show "undefined", for the length of the closing animation.
 */
export function useHeldWhileClosing<T extends Record<string, unknown>>(
  live: T,
  open: boolean | undefined,
): T {
  const [held, setHeld] = useState(live);
  const next = nextHeld(held, live, open);
  if (next !== held) setHeld(next);
  return open === false ? held : live;
}
export const DialogTrigger = D.Trigger;
export const DialogClose = D.Close;

/** Centered on desktop; a bottom sheet on small screens. */
export function DialogContent({
  title,
  description,
  children,
  className,
  dismissible = true,
}: {
  title: string;
  description?: string;
  children: ReactNode;
  className?: string;
  /** False for a step that must be finished (no close button, Escape and outside clicks do nothing). */
  dismissible?: boolean;
}) {
  const open = useContext(OpenContext);
  const shown = useHeldWhileClosing({ title, description, children }, open);
  const stay = dismissible ? undefined : (e: Event) => e.preventDefault();
  const drag = dismissible ? sheetDrag : undefined;
  return (
    <D.Portal>
      <D.Overlay className="fixed inset-0 z-50 bg-midnight/45 data-[state=closed]:animate-[fade-out_120ms_ease-in_both] data-[state=open]:animate-[fade-in_150ms_ease-out]" />
      <D.Content
        onEscapeKeyDown={stay}
        onPointerDownOutside={stay}
        onInteractOutside={stay}
        data-sheet
        className={cn(
          "fixed z-50 flex max-h-[92dvh] w-full flex-col overflow-hidden bg-panel outline-none",
          "inset-x-0 bottom-0 rounded-t-slab pb-[env(safe-area-inset-bottom)]",
          "sm:inset-auto sm:top-1/2 sm:left-1/2 sm:max-w-md sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-slab sm:pb-0",
          "max-sm:data-[state=closed]:animate-[sheet-out_160ms_ease-in_both] max-sm:data-[state=open]:animate-[sheet-in_240ms_cubic-bezier(.2,.9,.3,1)]",
          "sm:data-[state=closed]:animate-[dialog-out_120ms_ease-in_both] sm:data-[state=open]:animate-[dialog-in_200ms_cubic-bezier(.2,.9,.3,1)]",
          className,
        )}
      >
        {/* Phones: drag the top of the sheet down to close it. */}
        <div
          {...drag}
          className="absolute inset-x-0 top-0 z-10 flex h-7 touch-none justify-center pt-2 sm:hidden"
          aria-hidden
        >
          <span className="h-1.5 w-11 rounded-full bg-midnight/20" />
        </div>
        <D.Close data-sheet-close className="hidden" tabIndex={-1} aria-hidden />
        <div
          {...drag}
          className="flex items-start justify-between gap-4 px-6 pt-6 max-sm:touch-pan-x sm:px-8 sm:pt-8"
        >
          <div>
            <D.Title className={headingClasses("title")}>{shown.title}</D.Title>
            {shown.description ? (
              <D.Description className={textClasses({ size: "sm", className: "mt-1" })}>
                {shown.description}
              </D.Description>
            ) : (
              <D.Description className="sr-only">{shown.title}</D.Description>
            )}
          </div>
          {dismissible && (
            <D.Close
              aria-label="Close"
              className={iconButtonClasses({ variant: "soft", className: "-mt-2 -mr-2" })}
            >
              <X size={18} />
            </D.Close>
          )}
        </div>
        <div className="overflow-y-auto px-6 pt-5 pb-6 sm:px-8 sm:pb-8">{shown.children}</div>
      </D.Content>
    </D.Portal>
  );
}
