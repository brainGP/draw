import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

export const inputClasses =
  "h-10 w-full rounded-control border border-line bg-app px-3 text-sm text-fg placeholder:text-dim/70 transition-colors focus:border-accent focus:outline-none aria-[invalid=true]:border-danger";

export function Input({ className, ...props }: ComponentProps<"input">) {
  return <input className={cn(inputClasses, className)} {...props} />;
}

export function Label({ className, ...props }: ComponentProps<"label">) {
  return (
    <label className={cn("mb-1.5 block text-[13px] font-medium text-dim", className)} {...props} />
  );
}

export function FieldError({ id, children }: { id: string; children?: string | null }) {
  if (!children) return null;
  return (
    <p id={id} role="alert" className="mt-1.5 text-[13px] text-danger">
      {children}
    </p>
  );
}
