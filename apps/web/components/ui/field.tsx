import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

export const inputClasses =
  "h-12 w-full rounded-2xl border-2 border-transparent bg-elev px-4 text-[15px] text-fg placeholder:text-dim transition-colors focus:border-midnight focus:bg-paper focus:outline-none aria-[invalid=true]:border-danger";

export function Input({ className, ...props }: ComponentProps<"input">) {
  return <input className={cn(inputClasses, className)} {...props} />;
}

export function Label({ className, ...props }: ComponentProps<"label">) {
  return <label className={cn("mb-2 block text-sm font-semibold text-fg", className)} {...props} />;
}

export function FieldError({ id, children }: { id: string; children?: string | null }) {
  if (!children) return null;
  return (
    <p id={id} role="alert" className="mt-1.5 text-[13px] text-danger">
      {children}
    </p>
  );
}
