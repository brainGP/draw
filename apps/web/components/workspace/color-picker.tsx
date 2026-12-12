"use client";

import { useEffect, useRef, useState } from "react";
import { hex, hsvToRgb, parseHex, rgbToHsv, type Hsv } from "@/lib/drawing/color";
import { cn } from "@/lib/utils";

/** Brand colours first, then neutrals and a few classics. */
export const SWATCHES = [
  0x101014, 0xffffff, 0x59acff, 0x62d962, 0xff8cbc, 0xff7040, 0xffe359, 0x8b5cf6, 0x6b6b80,
  0xc8c8d8, 0x1d64c4, 0x1c7f3c, 0xc8321b, 0x7a4a2a, 0xf4efe6, 0x00b3b3,
];

/**
 * Saturation/value square + hue slider + hex + swatches. Hue is kept in local state so it
 * survives greys and black (where it can't be recovered from RGB). Pointer and keyboard.
 */
export function ColorPicker({
  value,
  onChange,
  recent = [],
  disabled,
}: {
  value: number;
  onChange: (c: number) => void;
  recent?: number[];
  disabled?: boolean;
}) {
  const [hsv, setHsv] = useState<Hsv>(() => rgbToHsv(value));
  const last = useRef(value);
  // Follow outside changes (eyedropper, swap, swatches) but keep our hue for greys.
  useEffect(() => {
    if (value === last.current) return;
    last.current = value;
    const next = rgbToHsv(value);
    setHsv((prev) => (next.s === 0 || next.v === 0 ? { ...next, h: prev.h } : next));
  }, [value]);

  const emit = (next: Hsv) => {
    setHsv(next);
    const c = hsvToRgb(next);
    last.current = c;
    onChange(c);
  };

  return (
    <div className={cn("space-y-3", disabled && "pointer-events-none opacity-50")}>
      <SvSquare hsv={hsv} onChange={emit} />
      <HueSlider hsv={hsv} onChange={emit} />
      <HexInput value={value} onChange={(c) => onChange(c)} />
      <SwatchGrid label="Swatches" colors={SWATCHES} value={value} onPick={onChange} />
      {recent.length > 0 && (
        <SwatchGrid label="Recent" colors={recent} value={value} onPick={onChange} />
      )}
    </div>
  );
}

function useDrag(onPoint: (x: number, y: number) => void) {
  const ref = useRef<HTMLDivElement>(null);
  const handlers = {
    onPointerDown(e: React.PointerEvent) {
      const el = ref.current!;
      el.setPointerCapture(e.pointerId);
      const r = el.getBoundingClientRect();
      onPoint((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
    },
    onPointerMove(e: React.PointerEvent) {
      const el = ref.current!;
      if (!el.hasPointerCapture(e.pointerId)) return;
      const r = el.getBoundingClientRect();
      onPoint((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
    },
  };
  return { ref, handlers };
}

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));

function SvSquare({ hsv, onChange }: { hsv: Hsv; onChange: (h: Hsv) => void }) {
  const { ref, handlers } = useDrag((x, y) =>
    onChange({ ...hsv, s: clamp01(x), v: 1 - clamp01(y) }),
  );
  const pure = hex(hsvToRgb({ h: hsv.h, s: 1, v: 1 }));
  const step = (e: React.KeyboardEvent) => {
    const d = e.shiftKey ? 0.1 : 0.02;
    const map: Record<string, [number, number]> = {
      ArrowLeft: [-d, 0],
      ArrowRight: [d, 0],
      ArrowUp: [0, d],
      ArrowDown: [0, -d],
    };
    const m = map[e.key];
    if (!m) return;
    e.preventDefault();
    onChange({ ...hsv, s: clamp01(hsv.s + m[0]), v: clamp01(hsv.v + m[1]) });
  };
  return (
    <div
      ref={ref}
      {...handlers}
      role="slider"
      tabIndex={0}
      aria-label="Saturation and brightness"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(hsv.s * 100)}
      aria-valuetext={`saturation ${Math.round(hsv.s * 100)}%, brightness ${Math.round(hsv.v * 100)}%`}
      onKeyDown={step}
      data-testid="sv-square"
      className="relative h-40 w-full cursor-crosshair touch-none rounded-2xl"
      style={{
        background: `linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, ${pure})`,
      }}
    >
      <span
        aria-hidden
        className="pointer-events-none absolute size-5 -translate-x-1/2 -translate-y-1/2 rounded-full border-[3px] border-paper ring-1 ring-midnight/40"
        style={{
          left: `${hsv.s * 100}%`,
          top: `${(1 - hsv.v) * 100}%`,
          backgroundColor: hex(hsvToRgb(hsv)),
        }}
      />
    </div>
  );
}

function HueSlider({ hsv, onChange }: { hsv: Hsv; onChange: (h: Hsv) => void }) {
  const { ref, handlers } = useDrag((x) => onChange({ ...hsv, h: clamp01(x) * 359.9 }));
  return (
    <div
      ref={ref}
      {...handlers}
      role="slider"
      tabIndex={0}
      aria-label="Hue"
      aria-valuemin={0}
      aria-valuemax={360}
      aria-valuenow={Math.round(hsv.h)}
      onKeyDown={(e) => {
        const d = e.shiftKey ? 15 : 3;
        if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
          e.preventDefault();
          onChange({ ...hsv, h: (hsv.h - d + 360) % 360 });
        } else if (e.key === "ArrowRight" || e.key === "ArrowUp") {
          e.preventDefault();
          onChange({ ...hsv, h: (hsv.h + d) % 360 });
        }
      }}
      className="relative h-5 w-full cursor-pointer touch-none rounded-full"
      style={{
        background:
          "linear-gradient(to right, #f00, #ff0 17%, #0f0 33%, #0ff 50%, #00f 67%, #f0f 83%, #f00)",
      }}
    >
      <span
        aria-hidden
        className="pointer-events-none absolute top-1/2 size-6 -translate-x-1/2 -translate-y-1/2 rounded-full border-[3px] border-paper ring-1 ring-midnight/40"
        style={{
          left: `${(hsv.h / 360) * 100}%`,
          backgroundColor: hex(hsvToRgb({ h: hsv.h, s: 1, v: 1 })),
        }}
      />
    </div>
  );
}

function HexInput({ value, onChange }: { value: number; onChange: (c: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const shown = draft ?? hex(value);
  const invalid = draft !== null && parseHex(draft) === null;
  return (
    <label className="flex items-center gap-2">
      <span className="text-[13px] font-semibold">Hex</span>
      <input
        value={shown}
        spellCheck={false}
        aria-invalid={invalid}
        onChange={(e) => {
          setDraft(e.target.value);
          const c = parseHex(e.target.value);
          if (c !== null) onChange(c);
        }}
        onBlur={() => setDraft(null)}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        }}
        className="h-10 min-w-0 flex-1 rounded-xl border-2 border-transparent bg-daylight px-3 font-mono text-sm uppercase focus:border-midnight focus:outline-none aria-[invalid=true]:border-danger"
      />
    </label>
  );
}

function SwatchGrid({
  label,
  colors,
  value,
  onPick,
}: {
  label: string;
  colors: number[];
  value: number;
  onPick: (c: number) => void;
}) {
  return (
    <div>
      <p className="mb-1.5 text-[12px] font-semibold text-dim">{label}</p>
      <div className="grid grid-cols-8 gap-1.5" role="radiogroup" aria-label={label}>
        {colors.map((c) => (
          <button
            key={c}
            type="button"
            role="radio"
            aria-checked={value === c}
            aria-label={hex(c)}
            onClick={() => onPick(c)}
            className={cn(
              "aspect-square w-full rounded-full ring-1 ring-midnight/15 transition-transform hover:scale-110",
              value === c && "ring-[3px] ring-midnight ring-offset-2 ring-offset-paper",
            )}
            style={{ backgroundColor: hex(c) }}
          />
        ))}
      </div>
    </div>
  );
}
