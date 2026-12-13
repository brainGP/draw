import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

/**
 * A placeholder block while something loads: the shape of what's coming, with a soft light
 * sweeping across (`.skeleton` in globals.css; still under reduced motion). Hidden from
 * screen readers; the region around it says it's busy (`aria-busy`).
 *
 *   tone  elev (on white cards) · paper (on the Daylight page background)
 */
export function Skeleton({
  tone = "elev",
  className,
  ...props
}: ComponentProps<"div"> & { tone?: "elev" | "paper" }) {
  return (
    <div
      aria-hidden
      data-tone={tone}
      className={cn("skeleton rounded-2xl", className)}
      {...props}
    />
  );
}

/** Lines of text: the last one shorter, like a real paragraph. */
export function SkeletonText({ lines = 2, className }: { lines?: number; className?: string }) {
  return (
    <div aria-hidden className={cn("space-y-2", className)}>
      {Array.from({ length: lines }, (_, i) => (
        <Skeleton
          key={i}
          className={cn("h-3 rounded-full", i === lines - 1 && lines > 1 ? "w-1/2" : "w-4/5")}
        />
      ))}
    </div>
  );
}
