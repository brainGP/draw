import { Skeleton } from "@/components/ui/skeleton";

/**
 * The drawing workspace while the page loads: the same top bar, tool rail, brush bar and
 * panels in their real places, with the artboard in the middle. No layout jump on arrival.
 */
export function WorkspaceSkeleton() {
  return (
    <div
      aria-busy="true"
      aria-label="Opening your canvas"
      className="fixed inset-0 overflow-hidden bg-[#e9e9f1]"
    >
      {/* Top bar */}
      <Skeleton tone="paper" className="absolute top-3 left-3 h-14 w-52 rounded-full" />
      <Skeleton tone="paper" className="absolute top-3 right-3 h-14 w-40 rounded-full md:w-64" />
      {/* Tool rail (desktop) */}
      <Skeleton
        tone="paper"
        className="absolute top-1/2 left-3 hidden h-[360px] w-[60px] -translate-y-1/2 rounded-full md:block"
      />
      {/* Panels (large screens) */}
      <div className="absolute top-20 right-3 bottom-3 hidden w-[300px] flex-col gap-3 min-[1600px]:w-[340px] lg:flex">
        <Skeleton tone="paper" className="h-[430px] rounded-slab" />
        <Skeleton tone="paper" className="flex-1 rounded-slab" />
      </div>
      {/* Artboard */}
      <div className="absolute inset-0 flex items-center justify-center p-24 max-md:px-6 max-md:pb-40 lg:pr-[340px]">
        <Skeleton tone="paper" className="aspect-[4/3] max-h-full w-full max-w-3xl rounded-none" />
      </div>
      {/* Brush bar (desktop) and dock (phone) */}
      <Skeleton
        tone="paper"
        className="absolute bottom-3 left-1/2 hidden h-14 w-[560px] -translate-x-1/2 rounded-full md:block lg:-ml-[150px]"
      />
      <div className="absolute inset-x-2 bottom-2 flex flex-col gap-2 md:hidden">
        <Skeleton tone="paper" className="h-14 rounded-full" />
        <Skeleton tone="paper" className="h-14 rounded-full" />
      </div>
    </div>
  );
}
