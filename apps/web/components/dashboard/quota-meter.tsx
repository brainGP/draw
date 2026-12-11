"use client";

import { useQuota } from "@/lib/projects/client";
import { cn } from "@/lib/utils";

export function QuotaMeter() {
  const { data } = useQuota();
  const used = data?.used ?? 0;
  const limit = data?.limit ?? 100;
  const pct = Math.min(100, Math.round((used / limit) * 100));
  const full = used >= limit;
  return (
    <div>
      <div className="mb-1.5 flex items-baseline justify-between text-[12px]">
        <span className="text-dim">Canvases</span>
        <span
          className={cn("tabular-nums", full ? "text-danger" : "text-fg")}
          data-testid="quota-label"
        >
          {data ? `${used} / ${limit}` : "–"}
        </span>
      </div>
      <div
        role="meter"
        aria-label="Canvas quota"
        aria-valuemin={0}
        aria-valuemax={limit}
        aria-valuenow={used}
        className="h-1.5 overflow-hidden rounded-full bg-elev"
      >
        <div
          className={cn(
            "h-full rounded-full transition-[width] duration-300",
            full ? "bg-danger" : "bg-accent",
          )}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}
