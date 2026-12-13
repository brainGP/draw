"use client";

import { X } from "lucide-react";
import { useEffect, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { iconButtonClasses } from "./icon-button";

/**
 * A phone bottom sheet (tool settings, colours, layers…): slides up, and closes with its ×,
 * a tap on the shade, Escape, or a drag down from its grab bar or top row, sliding away
 * each time. Mount it while open; `onClose` runs once it has slid out. Radix dialogs on
 * phones (`DialogContent`) use the same drag (`sheetDrag`).
 */
export function BottomSheet({
  title,
  onClose,
  children,
  className,
  heading,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  className?: string;
  /** Shown beside the ×; the title is used for screen readers either way. */
  heading?: ReactNode;
}) {
  const [closing, setClosing] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setClosing(true);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return (
    <div className="absolute inset-0 z-30" role="dialog" aria-modal="true" aria-label={title}>
      <button
        type="button"
        aria-label="Close"
        tabIndex={-1}
        className={cn(
          "absolute inset-0 bg-midnight/30",
          closing ? "animate-[fade-out_180ms_ease-in_both]" : "animate-[fade-in_150ms_ease-out]",
        )}
        onClick={() => setClosing(true)}
      />
      <div
        data-sheet
        className={cn(
          "absolute inset-x-0 bottom-0 flex max-h-[80dvh] flex-col rounded-t-slab bg-daylight",
          closing
            ? "animate-[sheet-out_180ms_ease-in_both]"
            : "animate-[sheet-in_260ms_cubic-bezier(.2,.9,.3,1)]",
          className,
        )}
        onAnimationEnd={(e) => {
          if (closing && e.target === e.currentTarget) onClose();
        }}
      >
        <div {...sheetDrag} className="flex shrink-0 touch-none items-center gap-2 pt-2 pr-2 pl-4">
          <span
            aria-hidden
            className="absolute top-2 left-1/2 h-1.5 w-11 -translate-x-1/2 rounded-full bg-midnight/20"
          />
          <span className="min-w-0 flex-1 truncate pt-2 text-[15px] font-extrabold">{heading}</span>
          <button
            type="button"
            aria-label="Close"
            data-sheet-close
            onClick={(e) => {
              // Dragged away already: just finish.
              const sheet = e.currentTarget.closest<HTMLElement>("[data-sheet]");
              if (sheet && "dismissed" in sheet.dataset) onClose();
              else setClosing(true);
            }}
            className={iconButtonClasses({ variant: "paper", className: "mt-2" })}
          >
            <X size={18} />
          </button>
        </div>
        <div className="min-h-0 overflow-y-auto overscroll-contain p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
          {children}
        </div>
      </div>
    </div>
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

export const sheetDrag = {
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
    el.dataset.dismissed = "";
    setTimeout(() => el.querySelector<HTMLElement>("[data-sheet-close]")?.click(), 170);
  } else {
    el.style.transition = "transform 260ms cubic-bezier(.2,.9,.3,1.1)";
    el.style.transform = "";
  }
}
