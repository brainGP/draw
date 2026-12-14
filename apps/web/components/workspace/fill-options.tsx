"use client";

import { Popover } from "radix-ui";
import { SlidersHorizontal } from "lucide-react";
import { hex } from "@/lib/drawing/color";
import type { FillSettings, Studio, StudioState } from "@/lib/drawing/studio";
import { cn } from "@/lib/utils";
import { Slider } from "./panels";
import { iconButtonClasses } from "@/components/ui/icon-button";
import { Spinner } from "@/components/ui/spinner";

export const FILL_STYLES: { id: FillSettings["style"]; label: string }[] = [
  { id: "solid", label: "Solid" },
  { id: "linear", label: "Gradient" },
  { id: "radial", label: "Radial" },
];

/** A small swatch of what each style paints with the current colour pair. */
export function StyleSwatch({
  style,
  a,
  b,
}: {
  style: FillSettings["style"];
  a: string;
  b: string;
}) {
  const bg =
    style === "solid"
      ? a
      : style === "linear"
        ? `linear-gradient(180deg, ${a}, ${b})`
        : `radial-gradient(circle at 50% 50%, ${a}, ${b} 75%)`;
  return (
    <span
      aria-hidden
      className="size-4 shrink-0 rounded-full ring-1 ring-midnight/20"
      style={{ background: bg }}
    />
  );
}

/** Solid / gradient / radial choice: one row of pills. */
export function FillStylePicker({
  studio,
  state,
  compact,
}: {
  studio: Studio;
  state: StudioState;
  compact?: boolean;
}) {
  const a = hex(state.color);
  const b = hex(state.secondaryColor);
  return (
    <div role="radiogroup" aria-label="Fill style" className="flex min-w-0 gap-1">
      {FILL_STYLES.map((s) => {
        const on = state.fill.style === s.id;
        return (
          <button
            key={s.id}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => studio.setFill({ style: s.id })}
            className={cn(
              "flex h-10 shrink-0 items-center gap-1.5 rounded-full px-3 text-[13px] font-semibold transition-colors active:scale-95",
              on ? "bg-midnight text-paper" : "bg-daylight hover:bg-midnight/10",
            )}
          >
            <StyleSwatch style={s.id} a={a} b={b} />
            <span className={cn(compact && "max-[459px]:sr-only")}>{s.label}</span>
          </button>
        );
      })}
    </div>
  );
}

/** Tolerance, grow and soft edge: the less used settings, folded away. */
export function FillSettingsFields({ studio, state }: { studio: Studio; state: StudioState }) {
  const f = state.fill;
  return (
    <div className="space-y-4">
      <Slider
        label="Tolerance"
        value={f.tolerance}
        min={0}
        max={255}
        step={1}
        format={(v) => `${Math.round((v / 255) * 100)}%`}
        onChange={(v) => studio.setFill({ tolerance: v })}
      />
      <Slider
        label="Close gaps"
        value={f.gap}
        min={0}
        max={32}
        step={1}
        format={(v) => (v ? `${v * 2} px` : "Off")}
        onChange={(v) => studio.setFill({ gap: v })}
      />
      <Slider
        label="Grow under lines"
        value={f.expand}
        min={0}
        max={8}
        step={1}
        format={(v) => `${v} px`}
        onChange={(v) => studio.setFill({ expand: v })}
      />
      <Slider
        label="Soft edge"
        value={f.soften}
        min={0}
        max={40}
        step={1}
        format={(v) => (v ? `${v} px` : "Off")}
        onChange={(v) => studio.setFill({ soften: v })}
      />
      <p className="px-1 text-[12px] leading-snug text-dim">
        {f.style === "solid"
          ? "Tap inside an outline to fill it, even with a small gap in the line. Gradients blend your two colours."
          : f.style === "linear"
            ? "Tap to blend top to bottom, or drag to set the direction."
            : "Tap to blend from the middle out, or drag from the centre to the edge."}
      </p>
    </div>
  );
}

/** The paint bucket's row in the tool bar. */
export function FillOptionsBar({ studio, state }: { studio: Studio; state: StudioState }) {
  return (
    <>
      <FillStylePicker studio={studio} state={state} compact />
      <span className="flex-1" />
      {state.filling && <Spinner size={18} className="text-dim" label="Filling…" />}
      <Popover.Root>
        <Popover.Trigger
          aria-label="Fill options"
          data-testid="fill-options"
          className={iconButtonClasses({
            variant: "soft",
            className: "data-[state=open]:bg-midnight data-[state=open]:text-paper",
          })}
        >
          <SlidersHorizontal size={18} />
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            side="top"
            align="end"
            sideOffset={14}
            collisionPadding={12}
            aria-label="Fill options"
            className="z-40 w-[280px] origin-(--radix-popover-content-transform-origin) rounded-card bg-paper p-4 outline-none data-[state=closed]:animate-[pop-out_90ms_ease-in_both] data-[state=open]:animate-[pop-in_150ms_cubic-bezier(.2,.9,.3,1.15)]"
          >
            <FillSettingsFields studio={studio} state={state} />
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </>
  );
}
