"use client";

import { X } from "lucide-react";
import { Dialog as D } from "radix-ui";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export const Dialog = D.Root;
export const DialogTrigger = D.Trigger;
export const DialogClose = D.Close;

/** Centered on desktop; a bottom sheet on small screens. */
export function DialogContent({
  title,
  description,
  children,
  className,
}: {
  title: string;
  description?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <D.Portal>
      <D.Overlay className="fixed inset-0 z-50 bg-black/60 backdrop-blur-[2px] data-[state=open]:animate-[fade-in_150ms_ease-out]" />
      <D.Content
        className={cn(
          "fixed z-50 flex max-h-[92dvh] w-full flex-col overflow-hidden border border-line bg-panel shadow-2xl outline-none",
          "inset-x-0 bottom-0 rounded-t-[16px] pb-[env(safe-area-inset-bottom)]",
          "sm:inset-auto sm:top-1/2 sm:left-1/2 sm:max-w-md sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-panel sm:pb-0",
          "data-[state=open]:animate-[dialog-in_180ms_ease-out]",
          className,
        )}
      >
        <div className="flex items-start justify-between gap-4 px-5 pt-5">
          <div>
            <D.Title className="text-[17px] font-semibold">{title}</D.Title>
            {description ? (
              <D.Description className="mt-1 text-sm text-dim">{description}</D.Description>
            ) : (
              <D.Description className="sr-only">{title}</D.Description>
            )}
          </div>
          <D.Close
            aria-label="Close"
            className="-mt-1 -mr-1 rounded-control p-1.5 text-dim hover:bg-elev hover:text-fg"
          >
            <X size={18} />
          </D.Close>
        </div>
        <div className="overflow-y-auto px-5 pt-4 pb-5">{children}</div>
      </D.Content>
    </D.Portal>
  );
}
