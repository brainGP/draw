"use client";

import { X } from "lucide-react";
import { Dialog as D } from "radix-ui";
import type { PointerEvent as ReactPointerEvent, ReactNode } from "react";
import { cn } from "@/lib/utils";
import { iconButtonClasses } from "./icon-button";
import { headingClasses, textClasses } from "./typography";

export const Dialog = D.Root;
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
  const stay = dismissible ? undefined : (e: Event) => e.preventDefault();
  const drag = dismissible ? SHEET_DRAG : undefined;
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
            <D.Title className={headingClasses("title")}>{title}</D.Title>
            {description ? (
              <D.Description className={textClasses({ size: "sm", className: "mt-1" })}>
                {description}
              </D.Description>
            ) : (
              <D.Description className="sr-only">{title}</D.Description>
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
        <div className="overflow-y-auto px-6 pt-5 pb-6 sm:px-8 sm:pb-8">{children}</div>
      </D.Content>
    </D.Portal>
  );
}

/**
 * Drag-to-close for the bottom sheet (phones): the sheet follows the finger down (resisting
 * upward), and goes when dragged far or flicked; otherwise it springs back. One drag at a
 * time on a page, so its state can live here.
 */
let dragging: { id: number; y0: number; t0: number; dy: number; el: HTMLElement } | null = null;

function sheetOf(e: ReactPointerEvent<HTMLElement>) {
  return e.currentTarget.closest<HTMLElement>("[data-sheet]");
}

const SHEET_DRAG = {
  onPointerDown(e: ReactPointerEvent<HTMLElement>) {
    if (!window.matchMedia("(max-width: 639px)").matches) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    // Buttons in the header (Close) keep their taps.
    if ((e.target as HTMLElement).closest("button, a, input")) return;
    const el = sheetOf(e);
    if (!el) return;
    dragging = { id: e.pointerId, y0: e.clientY, t0: e.timeStamp, dy: 0, el };
    e.currentTarget.setPointerCapture(e.pointerId);
    el.style.transition = "none";
  },
  onPointerMove(e: ReactPointerEvent<HTMLElement>) {
    const d = dragging;
    if (!d || e.pointerId !== d.id) return;
    const raw = e.clientY - d.y0;
    d.dy = raw > 0 ? raw : raw / 4; // a little give upward, then it resists
    d.el.style.transform = `translateY(${d.dy}px)`;
  },
  onPointerUp: endSheetDrag,
  onPointerCancel: endSheetDrag,
};

function endSheetDrag(e: ReactPointerEvent<HTMLElement>) {
  const d = dragging;
  if (!d || e.pointerId !== d.id) return;
  dragging = null;
  const { el, dy } = d;
  const speed = dy / Math.max(1, e.timeStamp - d.t0); // px per ms
  const h = el.getBoundingClientRect().height;
  if (e.type !== "pointercancel" && (dy > Math.min(140, h * 0.3) || (speed > 0.5 && dy > 24))) {
    el.style.transition = "transform 180ms cubic-bezier(.4,0,1,1)";
    el.style.transform = "translateY(100%)";
    // Closed already, so the exit animation doesn't run twice.
    el.style.animation = "none";
    setTimeout(() => el.querySelector<HTMLElement>("[data-sheet-close]")?.click(), 170);
  } else {
    el.style.transition = "transform 260ms cubic-bezier(.2,.9,.3,1.1)";
    el.style.transform = "";
  }
}
