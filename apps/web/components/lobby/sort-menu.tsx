"use client";

import { DropdownMenu } from "radix-ui";
import { ArrowDownUp, Check, ChevronDown } from "lucide-react";
import { SORT_OPTIONS, type SortKey } from "@/lib/projects/constants";

/** The lobby's "Sort by" control: a pill that opens a small menu (the app's menu style). */
export function SortMenu({ value, onChange }: { value: SortKey; onChange: (v: SortKey) => void }) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger
        aria-label={`Sort by: ${SORT_OPTIONS[value]}`}
        data-testid="lobby-sort"
        className="group flex h-11 shrink-0 items-center gap-2 rounded-full bg-paper pr-3.5 pl-4 text-sm font-semibold transition-colors outline-none hover:bg-elev focus-visible:outline-2 focus-visible:outline-midnight data-[state=open]:bg-elev"
      >
        <ArrowDownUp size={15} aria-hidden className="text-dim" />
        <span className="max-sm:hidden">{SORT_OPTIONS[value]}</span>
        <ChevronDown
          size={15}
          aria-hidden
          className="text-dim transition-transform duration-150 group-data-[state=open]:rotate-180"
        />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={8}
          className="z-50 min-w-52 origin-(--radix-dropdown-menu-content-transform-origin) rounded-[20px] bg-midnight p-1.5 text-paper data-[state=closed]:animate-[pop-out_90ms_ease-in_both] data-[state=open]:animate-[pop-in_150ms_cubic-bezier(.2,.9,.3,1.15)]"
        >
          <DropdownMenu.Label className="px-3.5 pt-1.5 pb-1 text-[11px] font-semibold tracking-wide text-paper/55 uppercase">
            Sort by
          </DropdownMenu.Label>
          <DropdownMenu.RadioGroup value={value} onValueChange={(v) => onChange(v as SortKey)}>
            {(Object.entries(SORT_OPTIONS) as [SortKey, string][]).map(([k, label]) => (
              <DropdownMenu.RadioItem
                key={k}
                value={k}
                className="flex h-10 cursor-default items-center gap-2.5 rounded-full pr-3 pl-3.5 text-[13px] font-semibold outline-none select-none data-highlighted:bg-paper/15"
              >
                <span className="flex-1">{label}</span>
                <DropdownMenu.ItemIndicator>
                  <Check size={15} aria-hidden />
                </DropdownMenu.ItemIndicator>
              </DropdownMenu.RadioItem>
            ))}
          </DropdownMenu.RadioGroup>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
