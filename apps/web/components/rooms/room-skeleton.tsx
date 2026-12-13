import { cardClasses } from "@/components/ui/card";
import { Skeleton, SkeletonText } from "@/components/ui/skeleton";

/** A room page while it loads: the centred card that the join screen and waiting room use. */
export function RoomSkeleton() {
  return (
    <main
      aria-busy="true"
      aria-label="Opening the room"
      className="flex min-h-dvh items-center justify-center bg-daylight p-4"
    >
      <div
        className={cardClasses({ padding: "none", className: "w-full max-w-md overflow-hidden" })}
      >
        <Skeleton className="h-44 rounded-none" />
        <div className="p-6 sm:p-8">
          <Skeleton className="h-7 w-2/3 rounded-xl" />
          <SkeletonText lines={2} className="mt-4" />
          <Skeleton className="mt-6 h-14 w-full rounded-full" />
        </div>
      </div>
    </main>
  );
}
