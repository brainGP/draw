import { Loader2 } from "lucide-react";
import { cn } from "@/lib/utils";

/** The one loading spinner. Decorative unless given a `label` (then it's announced). */
export function Spinner({
  size = 18,
  label,
  className,
}: {
  size?: number;
  label?: string;
  className?: string;
}) {
  return (
    <Loader2
      size={size}
      className={cn("shrink-0 animate-spin", className)}
      aria-hidden={label ? undefined : true}
      aria-label={label}
      role={label ? "status" : undefined}
    />
  );
}
