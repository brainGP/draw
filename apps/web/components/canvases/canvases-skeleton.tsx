import { cardClasses } from "@/components/ui/card";
import { Skeleton, SkeletonText } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

/** Same columns as the real grid, so nothing jumps when the cards arrive. */
export const PROJECT_GRID =
  "grid grid-cols-2 gap-3 sm:grid-cols-[repeat(auto-fill,minmax(210px,1fr))] lg:gap-4";

/** Placeholder cards (or rows) while the canvases load. */
export function ProjectGridSkeleton({
  layout = "grid",
  count = 8,
}: {
  layout?: "grid" | "list";
  count?: number;
}) {
  if (layout === "list") {
    return (
      <div aria-hidden className={cardClasses({ padding: "sm" })}>
        {Array.from({ length: Math.min(count, 6) }, (_, i) => (
          <div key={i} className="flex items-center gap-4 px-3 py-2.5">
            <Skeleton className="h-12 w-20 shrink-0 rounded-xl" />
            <SkeletonText lines={2} className="flex-1" />
            <Skeleton className="hidden h-3 w-24 rounded-full sm:block" />
          </div>
        ))}
      </div>
    );
  }
  return (
    <div aria-hidden className={PROJECT_GRID}>
      {Array.from({ length: count }, (_, i) => (
        <div
          key={i}
          className={cardClasses({ padding: "sm", className: "pop-in" })}
          style={{ "--i": i } as React.CSSProperties}
        >
          <Skeleton className="aspect-[4/3] rounded-panel" />
          <div className="space-y-2 p-3">
            <Skeleton className="h-3.5 w-2/3 rounded-full" />
            <Skeleton className="h-3 w-1/2 rounded-full" />
          </div>
        </div>
      ))}
    </div>
  );
}

/** The canvases page while it loads: banner, "Draw together", toolbar, then the cards. */
export function CanvasesPageSkeleton() {
  return (
    <div
      aria-busy="true"
      aria-label="Loading your canvases"
      className="mx-auto w-full max-w-[1440px] px-3 pt-3 pb-28 sm:px-6 lg:px-3 lg:pt-3 lg:pb-12"
    >
      <div className="rounded-slab bg-grass px-6 py-8 sm:px-10 sm:py-10">
        <Skeleton tone="paper" className="h-7 w-40 rounded-full opacity-80" />
        <Skeleton
          tone="paper"
          className="mt-4 h-12 w-[min(32rem,80%)] max-w-full rounded-2xl opacity-60"
        />
        <Skeleton tone="paper" className="mt-3 h-4 w-48 rounded-full opacity-60" />
      </div>
      <div className={cardClasses({ className: "mt-3 p-5 sm:p-7" })}>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="w-full max-w-xl">
            <Skeleton className="h-7 w-32 rounded-full" />
            <Skeleton className="mt-3 h-8 w-56 rounded-xl" />
            <Skeleton className="mt-2 h-4 w-80 max-w-full rounded-full" />
          </div>
          <Skeleton className="h-11 w-64 rounded-full max-sm:w-full" />
        </div>
        <div className="mt-5 grid gap-3 sm:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className={cn("h-24 rounded-card sm:h-56")} />
          ))}
        </div>
      </div>
      <div className="mt-8 mb-4 flex flex-wrap items-center gap-2">
        <Skeleton tone="paper" className="mr-auto h-8 w-44 rounded-xl" />
        <Skeleton tone="paper" className="h-11 w-full rounded-full sm:w-64" />
        <Skeleton tone="paper" className="h-11 w-40 max-w-full rounded-full" />
        <Skeleton tone="paper" className="h-[52px] w-[100px] rounded-full" />
      </div>
      <ProjectGridSkeleton />
    </div>
  );
}
