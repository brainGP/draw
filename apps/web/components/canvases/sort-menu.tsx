"use client";

import { DropdownMenu } from "radix-ui";
import { ArrowDownUp, Check, ChevronDown } from "lucide-react";
import { SORT_OPTIONS, type SortKey } from "@/lib/projects/constants";
import { useMessages } from "@/lib/i18n/client";
import { format } from "@/lib/i18n/format";
import { menuClasses } from "@/components/ui/menu";

/** The canvases page's "Sort by" control: a pill that opens a small menu (the app's menu style). */
export function SortMenu({ value, onChange }: { value: SortKey; onChange: (v: SortKey) => void }) {
  const t = useMessages().projects;
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger
        aria-label={format(t.sortByValue, { value: t.sort[value] })}
        data-testid="canvases-sort"
        className="group flex h-11 shrink-0 items-center gap-2 rounded-full bg-paper pr-3.5 pl-4 text-sm font-semibold transition-colors outline-none hover:bg-elev focus-visible:outline-2 focus-visible:outline-midnight data-[state=open]:bg-elev"
      >
        <ArrowDownUp size={15} aria-hidden className="text-dim" />
        <span className="max-sm:hidden">{t.sort[value]}</span>
        <ChevronDown
          size={15}
          aria-hidden
          className="text-dim transition-transform duration-150 group-data-[state=open]:rotate-180"
        />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="end" sideOffset={8} className={menuClasses.content}>
          <DropdownMenu.Label className={menuClasses.label}>{t.sortBy}</DropdownMenu.Label>
          <DropdownMenu.RadioGroup value={value} onValueChange={(v) => onChange(v as SortKey)}>
            {(Object.keys(SORT_OPTIONS) as SortKey[]).map((k) => (
              <DropdownMenu.RadioItem key={k} value={k} className={menuClasses.item}>
                <span className="flex-1">{t.sort[k]}</span>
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
