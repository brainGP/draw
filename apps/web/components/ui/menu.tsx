/**
 * The one look for every dark pop-up list: dropdown menus, right-click menus and selects
 * (Radix parts take these as `className`). Items are 44 px tall, like every other control.
 */
export const menuClasses = {
  content:
    "dt-float z-50 min-w-52 rounded-panel bg-midnight p-1.5 text-paper data-[state=closed]:pointer-events-none data-[state=closed]:animate-[pop-out_90ms_ease-in_both] data-[state=open]:animate-[pop-in_150ms_cubic-bezier(.2,.9,.3,1.15)]",
  item: "flex h-11 cursor-default items-center gap-3 rounded-full px-4 text-sm font-semibold outline-none select-none data-disabled:opacity-40 data-highlighted:bg-paper/15",
  /** Destructive items: a light coral that reads on Midnight (7:1). */
  danger: "text-[#ffb3a3]",
  label: "px-4 pt-2 pb-1 text-[11px] font-semibold tracking-wide text-paper/55 uppercase",
  separator: "mx-3 my-1 h-px bg-paper/15",
} as const;
