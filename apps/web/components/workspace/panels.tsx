"use client";

import type * as Engine from "@drawtogether/engine";
import {
  ArrowLeftRight,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Copy,
  Eye,
  EyeOff,
  GripVertical,
  Image as ImageIcon,
  ImagePlus,
  Lock,
  LockOpen,
  MoreHorizontal,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";
import { DropdownMenu, Select } from "radix-ui";
import { useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { hex } from "@/lib/drawing/color";
import { type Studio, type StudioState } from "@/lib/drawing/studio";
import { cn } from "@/lib/utils";
import { ColorPicker } from "./color-picker";
import { iconButtonClasses } from "@/components/ui/icon-button";
import { menuClasses } from "@/components/ui/menu";
import { headingClasses } from "@/components/ui/typography";

export { hex };

/** Shared slab look for every panel (DESIGN.md: rounded colour blocks, no shadows). */
export function PanelSlab({
  title,
  children,
  action,
  className,
}: {
  title: string;
  children: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <section aria-label={title} className={cn("rounded-card bg-paper p-4", className)}>
      <div className="mb-3 flex items-center justify-between gap-2 px-1">
        <h2 className={headingClasses("section")}>{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

/* ------------------------------------------------------------- sliders */

export function Slider({
  label,
  value,
  min,
  max,
  step,
  format,
  onChange,
  disabled,
  compact,
  quiet,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  format: (v: number) => string;
  onChange: (v: number) => void;
  disabled?: boolean;
  compact?: boolean;
  /** Compact only: the name for screen readers only (a busy bar, e.g. the eraser's). */
  quiet?: boolean;
}) {
  if (compact)
    return (
      <label className="flex min-w-0 flex-1 items-center gap-2 @max-[700px]/bar:gap-1.5">
        {/* A tight bar (see `@container/bar`): the value says enough; the name stays for
            screen readers. */}
        <span
          className={cn(
            "shrink-0 text-[12px] font-semibold text-dim @max-[700px]/bar:sr-only",
            quiet && "sr-only",
          )}
        >
          {label}
        </span>
        <input
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          disabled={disabled}
          aria-valuetext={format(value)}
          onChange={(e) => onChange(Number(e.target.value))}
          className="dt-range w-full min-w-16"
        />
        {/* Wide enough for "500 px" and "100%", so values never push into their neighbours. */}
        <span className="w-[2.75rem] shrink-0 text-right text-[12px] font-semibold whitespace-nowrap tabular-nums">
          {format(value)}
        </span>
      </label>
    );
  return (
    <label className="block">
      <span className="mb-1 flex items-baseline justify-between px-1 text-[12px] font-semibold">
        {label}
        <span className="text-dim tabular-nums">{format(value)}</span>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        aria-valuetext={format(value)}
        onChange={(e) => onChange(Number(e.target.value))}
        className="dt-range w-full"
      />
    </label>
  );
}

/**
 * Sizes move in half pixels. Only small brushes show the half ("2.5 px"); from 10 px on it's
 * whole pixels, so the label stays short ("101 px", never "100.5 px") and one line long.
 */
export const sizeLabel = (s: number) => `${s < 10 ? s : Math.round(s)} px`;

const sizeToSlider = (s: number) => Math.round(Math.sqrt(s) * 100) / 100;

export function SizeSlider({
  studio,
  state,
  compact,
  quiet,
}: {
  studio: Studio;
  state: StudioState;
  compact?: boolean;
  quiet?: boolean;
}) {
  return (
    <Slider
      label="Size"
      value={sizeToSlider(state.size)}
      min={1}
      max={Math.sqrt(500)}
      step={0.01}
      format={() => sizeLabel(state.size)}
      onChange={(v) => studio.setSize(v * v)}
      disabled={state.readOnly}
      compact={compact}
      quiet={quiet}
    />
  );
}

export function OpacitySlider({
  studio,
  state,
  compact,
  quiet,
}: {
  studio: Studio;
  state: StudioState;
  compact?: boolean;
  quiet?: boolean;
}) {
  return (
    <Slider
      label="Opacity"
      value={state.opacity}
      min={0.01}
      max={1}
      step={0.01}
      format={(v) => `${Math.round(v * 100)}%`}
      onChange={(v) => studio.setOpacity(v)}
      disabled={state.readOnly}
      compact={compact}
      quiet={quiet}
    />
  );
}

/** Line smoothing (all brushes): 0 = off. */
export function SmoothingSlider({
  studio,
  state,
  compact,
}: {
  studio: Studio;
  state: StudioState;
  compact?: boolean;
}) {
  return (
    <Slider
      label="Smoothing"
      value={state.smoothing}
      min={0}
      max={1}
      step={0.05}
      format={(v) => (v === 0 ? "Off" : `${Math.round(v * 100)}%`)}
      onChange={(v) => studio.setSmoothing(v)}
      disabled={state.readOnly}
      compact={compact}
    />
  );
}

/* ------------------------------------------------------- brush presets */

/** Device-independent pen response, kept with the brush on each new pen stroke. */
export function PenFeelControl({ studio, state }: { studio: Studio; state: StudioState }) {
  return (
    <div className="space-y-2">
      <span className="px-1 text-[12px] font-semibold">Pen pressure</span>
      <div role="group" aria-label="Pen pressure response" className="flex gap-1.5">
        {(["light", "default", "firm"] as const).map((feel) => (
          <button
            key={feel}
            type="button"
            aria-pressed={state.penFeel === feel}
            disabled={state.readOnly}
            onClick={() => studio.setPenFeel(feel)}
            className={cn(
              "h-8 flex-1 rounded-full px-2 text-[12px] font-bold disabled:opacity-50",
              state.penFeel === feel ? "bg-midnight text-sunshine" : "bg-daylight hover:bg-elev",
            )}
          >
            {feel === "light" ? "Light" : feel === "firm" ? "Firm" : "Default"}
          </button>
        ))}
      </div>
      <p className="px-1 text-[12px] leading-snug text-dim">
        Light needs less pressure. Firm gives finer control at low pressure. For pressure-sensitive
        pen brushes.
      </p>
      {state.pressure === "binary" && (
        <p role="status" className="px-1 text-[12px] leading-snug text-dim">
          Pressure not detected. Check your tablet driver and browser settings.
        </p>
      )}
    </div>
  );
}

/**
 * How each brush's sample stroke looks in the menus: width (px in a 22 × 14 box), opacity,
 * a flat nib (calligraphy, flat brush, highlighter), a grainy dotted edge, or a dashed
 * eraser line. Original, simple glyphs, not pictures of real products.
 */
const GLYPH: Record<
  Engine.BrushPresetId,
  { w: number; o?: number; grain?: boolean; flat?: boolean; erase?: boolean; taper?: boolean }
> = {
  pencil: { w: 1.5, grain: true },
  "pencil-hard": { w: 1, o: 0.55, grain: true },
  "pencil-soft": { w: 2.6, grain: true },
  mechanical: { w: 1 },
  "colored-pencil": { w: 2, o: 0.85, grain: true },
  charcoal: { w: 4, o: 0.85, grain: true },
  ink: { w: 2.5, taper: true },
  fineliner: { w: 1.8 },
  technical: { w: 1 },
  "brush-pen": { w: 4, taper: true },
  calligraphy: { w: 4, flat: true },
  marker: { w: 5, flat: true },
  "felt-tip": { w: 3.5 },
  highlighter: { w: 6, o: 0.4, flat: true },
  blend: { w: 5 },
  "round-brush": { w: 4.5, o: 0.85, taper: true },
  "flat-brush": { w: 6, flat: true },
  gouache: { w: 5 },
  watercolor: { w: 7, o: 0.35 },
  crayon: { w: 3.5, o: 0.9, grain: true },
  airbrush: { w: 6, o: 0.55 },
  "hard-airbrush": { w: 5, o: 0.7 },
  "soft-eraser": { w: 6, o: 0.55, erase: true },
  eraser: { w: 4, erase: true },
};

const GLYPH_PATH = "M2 10 C 6 2, 10 2, 12 7 S 18 12, 20 4";

/** GLYPH_PATH's two cubic segments (the S's first control point reflected), for tapering. */
const GLYPH_CURVES: [number, number][][] = [
  [
    [2, 10],
    [6, 2],
    [10, 2],
    [12, 7],
  ],
  [
    [12, 7],
    [14, 12],
    [18, 12],
    [20, 4],
  ],
];

const taperCache = new Map<number, string>();

/**
 * A pressure stroke as a filled outline: the wave from GLYPH_PATH, widest in the middle and
 * thinning smoothly to fine points at both ends (as an ink or brush pen line does), instead
 * of a stroked line of one width.
 */
function taperOutline(width: number): string {
  const hit = taperCache.get(width);
  if (hit) return hit;
  const pts: { x: number; y: number; nx: number; ny: number }[] = [];
  const N = 24;
  GLYPH_CURVES.forEach(([a, b, c, d], seg) => {
    for (let i = seg ? 1 : 0; i <= N; i++) {
      const t = i / N;
      const u = 1 - t;
      const x = u * u * u * a[0] + 3 * u * u * t * b[0] + 3 * u * t * t * c[0] + t * t * t * d[0];
      const y = u * u * u * a[1] + 3 * u * u * t * b[1] + 3 * u * t * t * c[1] + t * t * t * d[1];
      const dx = 3 * u * u * (b[0] - a[0]) + 6 * u * t * (c[0] - b[0]) + 3 * t * t * (d[0] - c[0]);
      const dy = 3 * u * u * (b[1] - a[1]) + 6 * u * t * (c[1] - b[1]) + 3 * t * t * (d[1] - c[1]);
      const len = Math.hypot(dx, dy) || 1;
      pts.push({ x, y, nx: -dy / len, ny: dx / len });
    }
  });
  const last = pts.length - 1;
  const side = (sign: number) =>
    pts.map((p, i) => {
      const half = (width / 2) * (0.12 + 0.88 * Math.sin((Math.PI * i) / last) ** 0.75);
      return `${(p.x + sign * p.nx * half).toFixed(2)} ${(p.y + sign * p.ny * half).toFixed(2)}`;
    });
  const d = `M${side(1).join(" L")} L${side(-1).reverse().join(" L")} Z`;
  taperCache.set(width, d);
  return d;
}

/** Small original glyph per preset: a stroke whose shape hints at the brush. */
export function BrushGlyph({ id, light }: { id: Engine.BrushPresetId; light?: boolean }) {
  const g = GLYPH[id] ?? { w: 2.5 };
  const ink = light ? "var(--paper)" : "var(--midnight)";
  if (id === "blend")
    return (
      <svg width="26" height="14" viewBox="0 0 22 14" aria-hidden className="shrink-0">
        <defs>
          <linearGradient id="dt-blend-glyph" x1="0" x2="1" y1="0" y2="0">
            <stop offset="0" stopColor="#ffcf3f" />
            <stop offset="1" stopColor="#ff5fa2" />
          </linearGradient>
        </defs>
        <path
          d={GLYPH_PATH}
          fill="none"
          stroke="url(#dt-blend-glyph)"
          strokeWidth={g.w}
          strokeLinecap="round"
        />
      </svg>
    );
  return (
    <svg width="26" height="14" viewBox="0 0 22 14" aria-hidden className="shrink-0">
      {g.taper ? (
        // Thick in the middle, thinning smoothly to fine points at both ends.
        <path d={taperOutline(g.w)} fill={ink} opacity={g.o ?? 1} />
      ) : (
        <path
          d={GLYPH_PATH}
          fill="none"
          stroke={ink}
          strokeWidth={g.w}
          strokeLinecap={g.flat ? "butt" : "round"}
          strokeLinejoin={g.flat ? "bevel" : "round"}
          strokeDasharray={g.erase ? "2 3" : g.grain ? "0.6 0.9" : undefined}
          opacity={g.o ?? 1}
        />
      )}
    </svg>
  );
}

/** The brush menu's families, in the order artists reach for them (engine `BRUSH_FAMILIES`). */
const FAMILIES: { id: Engine.BrushFamilyId; name: string; hint: string }[] = [
  { id: "pencils", name: "Pencils", hint: "Sketching and shading" },
  { id: "pens", name: "Pens & ink", hint: "Clean lines and lettering" },
  { id: "markers", name: "Markers", hint: "Flat colour and highlights" },
  { id: "paint", name: "Paint", hint: "Brushes, washes and blends" },
  { id: "airbrush", name: "Airbrush", hint: "Soft shading and glow" },
  { id: "erasers", name: "Erasers", hint: "Clean or soft removal" },
];

/**
 * The current brush as a dropdown: glyph + name. It lists the brush families; pointing at
 * one (or tapping it) opens its brushes beside it, each with a sample stroke and a line on
 * what it's for.
 */
export function BrushMenu({
  studio,
  state,
  presets,
}: {
  studio: Studio;
  state: StudioState;
  presets: readonly Engine.BrushPreset[];
}) {
  const current = state.tool === "eraser" ? state.eraserId : state.brushId;
  const preset = presets.find((p) => p.id === current);
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger
        disabled={state.readOnly || !preset}
        aria-label={`Brush: ${preset?.name ?? "loading"}`}
        data-testid="brush-menu"
        className="flex h-10 min-w-0 shrink-0 items-center gap-2 rounded-full bg-daylight pr-3 pl-3.5 text-[13px] font-semibold hover:bg-elev disabled:opacity-50"
      >
        {preset && <BrushGlyph id={preset.id} />}
        <span className="max-w-28 truncate @max-[600px]/bar:max-w-20 @max-[360px]/bar:max-w-14">
          {preset?.name ?? "Brush"}
        </span>
        <ChevronDown size={14} aria-hidden className="shrink-0" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          sideOffset={8}
          align="start"
          collisionPadding={8}
          className={cn(menuClasses.content, "w-60")}
        >
          <DropdownMenu.Label className={menuClasses.label}>Brushes</DropdownMenu.Label>
          <BrushFamilyItems studio={studio} state={state} presets={presets} />
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

/**
 * The brush families as menu rows; each opens its brushes beside it (on hover, tap or →).
 * Shared by the brush bar's menu and the tool rail's Brush flyout. `only`: these families.
 */
export function BrushFamilyItems({
  studio,
  state,
  presets,
  only,
}: {
  studio: Studio;
  state: StudioState;
  presets: readonly Engine.BrushPreset[];
  only?: readonly Engine.BrushFamilyId[];
}) {
  const current = state.tool === "eraser" ? state.eraserId : state.brushId;
  return (
    <>
      {FAMILIES.filter((f) => !only || only.includes(f.id)).map((f) => {
        const list = presets.filter((p) => p.family === f.id);
        if (list.length === 0) return null;
        const here = list.find((p) => p.id === current);
        const shown =
          here ??
          list.find((p) => p.id === (f.id === "erasers" ? state.eraserId : state.brushId)) ??
          list[0];
        return (
          <DropdownMenu.Sub key={f.id}>
            <DropdownMenu.SubTrigger
              className={cn(menuClasses.item, "h-12 pr-2.5 data-[state=open]:bg-paper/15")}
              data-family={f.id}
            >
              <BrushGlyph id={shown.id} light />
              <span className="flex min-w-0 flex-1 flex-col leading-tight">
                <span>{f.name}</span>
                <span className="truncate text-[11px] font-medium text-paper/60">
                  {here ? here.name : `${list.length} brushes`}
                </span>
              </span>
              {here && <span className="size-1.5 shrink-0 rounded-full bg-sunshine" aria-hidden />}
              <ChevronRight size={15} aria-hidden className="shrink-0 text-paper/60" />
            </DropdownMenu.SubTrigger>
            <DropdownMenu.Portal>
              <DropdownMenu.SubContent
                sideOffset={6}
                alignOffset={-6}
                collisionPadding={8}
                className={cn(menuClasses.content, "w-72 max-w-[calc(100vw-16px)]")}
              >
                <DropdownMenu.Label className={menuClasses.label}>
                  {f.name} · {f.hint}
                </DropdownMenu.Label>
                <BrushPresetItems studio={studio} list={list} current={current} />
              </DropdownMenu.SubContent>
            </DropdownMenu.Portal>
          </DropdownMenu.Sub>
        );
      })}
    </>
  );
}

/** One menu row per brush: a sample stroke, its name and what it's for; ✓ on the current one. */
export function BrushPresetItems({
  studio,
  list,
  current,
}: {
  studio: Studio;
  list: readonly Engine.BrushPreset[];
  current: string;
}) {
  return (
    <>
      {list.map((p) => (
        <DropdownMenu.Item
          key={p.id}
          className={cn(menuClasses.item, "h-auto min-h-12 rounded-[20px] py-2")}
          onSelect={() => studio.setPreset(p.id)}
        >
          <BrushGlyph id={p.id} light />
          <span className="flex min-w-0 flex-1 flex-col leading-tight">
            <span>{p.name}</span>
            <span className="text-[11.5px] font-medium text-paper/60">{p.hint}</span>
          </span>
          {current === p.id && <Check size={14} aria-hidden className="shrink-0" />}
        </DropdownMenu.Item>
      ))}
    </>
  );
}

/* ----------------------------------------------------------- colours */

/**
 * Primary (front) and secondary (back) colours. The front disc opens the picker; the back
 * disc swaps them (also X).
 */
export function ColorPair({
  state,
  studio,
  onOpen,
  size = "md",
}: {
  state: StudioState;
  studio: Studio;
  onOpen?: () => void;
  size?: "sm" | "md";
}) {
  const d = size === "sm" ? "size-6" : "size-7";
  return (
    <div className={cn("relative shrink-0", size === "sm" ? "size-9" : "size-11")}>
      <button
        type="button"
        aria-label={`Secondary colour ${hex(state.secondaryColor)}: swap (X)`}
        title="Swap colours (X)"
        onClick={() => studio.swapColors()}
        disabled={state.readOnly}
        className={cn("absolute right-0 bottom-0 rounded-full ring-2 ring-paper", d)}
        style={{ backgroundColor: hex(state.secondaryColor) }}
      >
        <span className="absolute inset-0 rounded-full ring-1 ring-midnight/25" />
      </button>
      <button
        type="button"
        aria-label={`Current colour ${hex(state.color)}`}
        title={`${hex(state.color)}: pick a colour`}
        onClick={onOpen}
        className={cn("absolute top-0 left-0 rounded-full ring-2 ring-paper", d)}
        style={{ backgroundColor: hex(state.color) }}
      >
        <span className="absolute inset-0 rounded-full ring-1 ring-midnight/25" />
      </button>
    </div>
  );
}

export function ColorPanel({
  studio,
  state,
  bare,
}: {
  studio: Studio;
  state: StudioState;
  /** Without the slab (inside a popover). */
  bare?: boolean;
}) {
  const header = (
    <div className="flex items-center gap-1.5">
      <ColorPair state={state} studio={studio} size="sm" />
      <button
        type="button"
        onClick={() => studio.swapColors()}
        disabled={state.readOnly}
        aria-label="Swap colours (X)"
        title="Swap colours (X)"
        className={iconButtonClasses()}
      >
        <ArrowLeftRight size={16} />
      </button>
    </div>
  );
  const picker = (
    <ColorPicker
      value={state.color}
      onChange={(c) => studio.setColor(c)}
      recent={state.recentColors}
      disabled={state.readOnly}
    />
  );
  if (bare)
    return (
      <div className="space-y-3">
        <div className="flex items-center justify-between px-1">
          <h2 className={headingClasses("section")}>Colour</h2>
          {header}
        </div>
        {picker}
      </div>
    );
  return (
    <PanelSlab title="Colour" action={header}>
      {picker}
    </PanelSlab>
  );
}

/* ------------------------------------------------------------ layers */

const BLENDS: { id: Engine.BlendMode; label: string }[] = [
  { id: "normal", label: "Normal" },
  { id: "multiply", label: "Multiply" },
  { id: "screen", label: "Screen" },
  { id: "add", label: "Add" },
];

/**
 * Dragging layers to reorder them. The row being dragged follows the pointer, lifted; the
 * others slide out of its way; on release the layer moves (one undo step) and every row
 * glides from where it was to where it now is (FLIP, Web Animations). Arrow buttons and
 * other people's reordering glide the same way.
 */
type LayerDrag = {
  id: string;
  pointerId: number;
  from: number;
  to: number;
  startY: number;
  dy: number;
  /** Row pitch (height + gap), px. */
  pitch: number;
};

function useLayerOrderAnimation(order: string) {
  const list = useRef<HTMLUListElement>(null);
  const rects = useRef(new Map<string, number>());
  const lastOrder = useRef(order);
  useLayoutEffect(() => {
    const ul = list.current;
    if (!ul) return;
    const rows = [...ul.querySelectorAll<HTMLElement>("[data-layer-id]")];
    const now = new Map(rows.map((r) => [r.dataset.layerId!, r.getBoundingClientRect().top]));
    const reduce =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (order !== lastOrder.current && !reduce) {
      for (const r of rows) {
        const before = rects.current.get(r.dataset.layerId!);
        const after = now.get(r.dataset.layerId!)!;
        if (before === undefined || Math.abs(before - after) < 0.5) continue;
        r.animate(
          [{ transform: `translateY(${before - after}px)` }, { transform: "translateY(0)" }],
          { duration: 260, easing: "cubic-bezier(.2,.9,.3,1.05)" },
        );
      }
    }
    lastOrder.current = order;
    rects.current = now;
  });
  return list;
}

export function LayersPanel({ studio, state }: { studio: Studio; state: StudioState }) {
  const active = state.layers.find((l) => l.id === state.activeLayerId) ?? null;
  const full = state.layers.length >= state.layerLimit;
  const [renaming, setRenaming] = useState<string | null>(null);
  const [drag, setDrag] = useState<LayerDrag | null>(null);
  const list = useLayerOrderAnimation(state.layers.map((l) => l.id).join(","));
  const n = state.layers.length;

  const startDrag = (e: ReactPointerEvent<HTMLElement>, id: string, from: number) => {
    if (state.readOnly || n < 2 || (e.pointerType === "mouse" && e.button !== 0)) return;
    const rows = list.current?.querySelectorAll<HTMLElement>("[data-layer-id]");
    if (!rows?.length) return;
    const pitch =
      rows.length > 1
        ? rows[1].getBoundingClientRect().top - rows[0].getBoundingClientRect().top
        : rows[0].getBoundingClientRect().height + 4;
    e.currentTarget.setPointerCapture(e.pointerId);
    e.preventDefault();
    setDrag({ id, pointerId: e.pointerId, from, to: from, startY: e.clientY, dy: 0, pitch });
  };
  const moveDrag = (e: ReactPointerEvent<HTMLElement>) => {
    if (!drag || e.pointerId !== drag.pointerId) return;
    // Kept within the list (a little past each end).
    const min = -drag.from * drag.pitch - drag.pitch * 0.4;
    const max = (n - 1 - drag.from) * drag.pitch + drag.pitch * 0.4;
    const dy = Math.min(max, Math.max(min, e.clientY - drag.startY));
    const to = Math.min(n - 1, Math.max(0, drag.from + Math.round(dy / drag.pitch)));
    setDrag({ ...drag, dy, to });
  };
  const endDrag = (e: ReactPointerEvent<HTMLElement>, cancel = false) => {
    if (!drag || e.pointerId !== drag.pointerId) return;
    // Both in one render: the list's new order and the rows' offsets cleared, so the glide
    // starts from where each row is on screen now.
    if (!cancel && drag.to !== drag.from) studio.moveLayerTo(drag.id, drag.to);
    setDrag(null);
  };
  const offset = (j: number) => {
    if (!drag) return 0;
    if (j === drag.from) return drag.dy;
    if (drag.from < drag.to && j > drag.from && j <= drag.to) return -drag.pitch;
    if (drag.to < drag.from && j >= drag.to && j < drag.from) return drag.pitch;
    return 0;
  };
  return (
    <PanelSlab
      title="Layers"
      action={
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => studio.pickImage()}
            disabled={state.readOnly || full || state.importing}
            aria-label="Add an image"
            title={full ? `Up to ${state.layerLimit} layers` : "Add an image as a new layer"}
            data-testid="add-image"
            className={iconButtonClasses({ variant: "soft" })}
          >
            <ImagePlus size={17} aria-hidden />
          </button>
          <button
            type="button"
            onClick={() => studio.addLayer()}
            disabled={state.readOnly || full}
            title={full ? `Up to ${state.layerLimit} layers` : "Add a layer above the selected one"}
            className="flex h-9 items-center gap-1.5 rounded-full bg-grass px-3 text-[13px] font-semibold text-midnight disabled:opacity-50"
          >
            <Plus size={16} aria-hidden /> Add layer
          </button>
        </div>
      }
    >
      <ul
        ref={list}
        className="space-y-1"
        aria-label="Layer list"
        data-testid="layer-list"
        data-dragging={drag ? "true" : undefined}
      >
        {state.layers.map((l, i) => {
          const selected = l.id === state.activeLayerId;
          const lifted = drag?.id === l.id;
          return (
            <li
              key={l.id}
              data-testid="layer-row"
              data-layer-id={l.id}
              data-selected={selected}
              data-picked={selected && state.layerPicked ? "true" : undefined}
              data-kind={l.kind ?? "drawing"}
              style={drag ? { transform: `translateY(${offset(i)}px)` } : undefined}
              className={cn(
                "settle-in relative flex items-center gap-0.5 rounded-2xl p-1",
                selected ? "bg-sky/30" : "hover:bg-daylight",
                // Picked (Delete removes it): a ring says the keyboard is on the layer now.
                selected && state.layerPicked && !drag && "ring-2 ring-midnight/70 ring-inset",
                lifted
                  ? "z-10 scale-[1.02] bg-paper shadow-[0_14px_32px_-12px_rgba(16,16,20,0.45)] ring-2 ring-midnight/10 transition-[scale,box-shadow] duration-150"
                  : drag
                    ? "transition-[transform,background-color] duration-200 ease-[cubic-bezier(.2,.9,.3,1.05)]"
                    : "transition-colors duration-150",
              )}
            >
              <span
                role="button"
                tabIndex={state.readOnly ? -1 : 0}
                aria-label={`Drag to reorder ${l.name}`}
                aria-disabled={state.readOnly || n < 2}
                data-testid="layer-grip"
                title="Drag to reorder (or use ↑ ↓)"
                onPointerDown={(e) => startDrag(e, l.id, i)}
                onPointerMove={moveDrag}
                onPointerUp={(e) => endDrag(e)}
                onPointerCancel={(e) => endDrag(e, true)}
                onKeyDown={(e) => {
                  if (state.readOnly) return;
                  if (e.key === "ArrowUp" && i > 0) {
                    e.preventDefault();
                    studio.moveLayer(l.id, 1);
                  } else if (e.key === "ArrowDown" && i < n - 1) {
                    e.preventDefault();
                    studio.moveLayer(l.id, -1);
                  }
                }}
                className={cn(
                  "flex h-9 w-5 shrink-0 touch-none items-center justify-center rounded-lg text-midnight/35 outline-none focus-visible:ring-2 focus-visible:ring-midnight",
                  state.readOnly || n < 2
                    ? "cursor-default opacity-40"
                    : lifted
                      ? "cursor-grabbing text-midnight"
                      : "cursor-grab hover:text-midnight",
                )}
              >
                <GripVertical size={15} aria-hidden />
              </span>
              <IconToggle
                label={l.visible ? `Hide ${l.name}` : `Show ${l.name}`}
                on={l.visible}
                disabled={state.readOnly}
                onClick={() => studio.updateLayer(l.id, { visible: !l.visible })}
                icon={l.visible ? <Eye size={16} /> : <EyeOff size={16} className="text-dim" />}
              />
              {renaming === l.id ? (
                <RenameInput
                  name={l.name}
                  onDone={(name) => {
                    setRenaming(null);
                    if (name && name !== l.name) studio.updateLayer(l.id, { name });
                  }}
                />
              ) : (
                <button
                  type="button"
                  onClick={() => studio.pickLayer(l.id)}
                  onDoubleClick={() => !state.readOnly && setRenaming(l.id)}
                  aria-pressed={selected}
                  className={cn(
                    "flex min-w-0 flex-1 items-center gap-1.5 py-1.5 pl-1 text-left text-sm font-semibold",
                    !l.visible && "text-dim",
                  )}
                >
                  {l.kind === "image" && (
                    <ImageIcon size={14} className="shrink-0 text-dim" aria-label="Image layer" />
                  )}
                  <span className="truncate">{l.name}</span>
                </button>
              )}
              {l.locked && (
                <IconToggle
                  label={`Unlock ${l.name}`}
                  on
                  disabled={state.readOnly}
                  onClick={() => studio.updateLayer(l.id, { locked: false })}
                  icon={<Lock size={15} />}
                />
              )}
              <IconToggle
                label={`Move ${l.name} up`}
                disabled={state.readOnly || i === 0}
                onClick={() => studio.moveLayer(l.id, 1)}
                icon={<ChevronUp size={16} />}
              />
              <IconToggle
                label={`Move ${l.name} down`}
                disabled={state.readOnly || i === state.layers.length - 1}
                onClick={() => studio.moveLayer(l.id, -1)}
                icon={<ChevronDown size={16} />}
              />
              <LayerMenu
                layer={l}
                studio={studio}
                state={state}
                onRename={() => setRenaming(l.id)}
              />
            </li>
          );
        })}
      </ul>
      {active && (
        <div className="mt-3 space-y-3 rounded-2xl bg-daylight p-3">
          <Slider
            label="Layer opacity"
            value={active.opacity}
            min={0}
            max={1}
            step={0.01}
            format={(v) => `${Math.round(v * 100)}%`}
            onChange={(v) => studio.updateLayer(active.id, { opacity: v })}
            disabled={state.readOnly}
          />
          <BlendSelect
            value={BLENDS.some((b) => b.id === active.blend) ? active.blend : "normal"}
            disabled={state.readOnly}
            onChange={(blend) => studio.updateLayer(active.id, { blend })}
          />
        </div>
      )}
    </PanelSlab>
  );
}

function RenameInput({ name, onDone }: { name: string; onDone: (name: string) => void }) {
  const done = useRef(false);
  const finish = (v: string) => {
    if (done.current) return;
    done.current = true;
    onDone(v.trim());
  };
  return (
    <input
      autoFocus
      defaultValue={name}
      maxLength={64}
      aria-label="Layer name"
      onFocus={(e) => e.target.select()}
      onBlur={(e) => finish(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter") finish((e.target as HTMLInputElement).value);
        if (e.key === "Escape") finish(name);
      }}
      className="h-9 min-w-0 flex-1 rounded-xl border-2 border-midnight bg-paper px-2 text-sm font-semibold focus:outline-none"
    />
  );
}

function LayerMenu({
  layer,
  studio,
  state,
  onRename,
}: {
  layer: Engine.LayerView;
  studio: Studio;
  state: StudioState;
  onRename: () => void;
}) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger
        aria-label={`More for ${layer.name}`}
        disabled={state.readOnly}
        className={iconButtonClasses({ className: "hover:bg-paper" })}
      >
        <MoreHorizontal size={16} />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="end" sideOffset={6} className={menuClasses.content}>
          <DropdownMenu.Item className={menuClasses.item} onSelect={onRename}>
            <Pencil size={15} aria-hidden /> Rename
          </DropdownMenu.Item>
          <DropdownMenu.Item
            className={menuClasses.item}
            disabled={state.layers.length >= state.layerLimit}
            onSelect={() => studio.duplicateLayer(layer.id)}
          >
            <Copy size={15} aria-hidden /> Duplicate
          </DropdownMenu.Item>
          <DropdownMenu.Item
            className={menuClasses.item}
            onSelect={() => studio.updateLayer(layer.id, { locked: !layer.locked })}
          >
            {layer.locked ? <LockOpen size={15} aria-hidden /> : <Lock size={15} aria-hidden />}
            {layer.locked ? "Unlock" : "Lock"}
          </DropdownMenu.Item>
          <DropdownMenu.Separator className={menuClasses.separator} />
          <DropdownMenu.Item
            className={cn(menuClasses.item, menuClasses.danger)}
            disabled={state.layers.length <= 1}
            onSelect={() => studio.removeLayer(layer.id)}
          >
            <Trash2 size={15} aria-hidden /> <span className="flex-1">Delete layer</span>
            <kbd className="font-mono text-[11px] text-paper/55">Del</kbd>
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

function BlendSelect({
  value,
  onChange,
  disabled,
}: {
  value: Engine.BlendMode;
  onChange: (b: Engine.BlendMode) => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-3 px-1">
      <span className="text-[12px] font-semibold" id="blend-label">
        Blend
      </span>
      <Select.Root
        value={value}
        onValueChange={(v) => onChange(v as Engine.BlendMode)}
        disabled={disabled}
      >
        <Select.Trigger
          aria-labelledby="blend-label"
          data-testid="blend-select"
          className="flex h-9 min-w-32 items-center justify-between gap-2 rounded-full bg-paper px-3.5 text-[13px] font-semibold disabled:opacity-50"
        >
          <Select.Value />
          <Select.Icon>
            <ChevronDown size={14} />
          </Select.Icon>
        </Select.Trigger>
        <Select.Portal>
          <Select.Content position="popper" sideOffset={6} className={menuClasses.content}>
            <Select.Viewport>
              {BLENDS.map((b) => (
                <Select.Item key={b.id} value={b.id} className={menuClasses.item}>
                  <Select.ItemText>{b.label}</Select.ItemText>
                  <Select.ItemIndicator className="ml-auto">
                    <Check size={14} />
                  </Select.ItemIndicator>
                </Select.Item>
              ))}
            </Select.Viewport>
          </Select.Content>
        </Select.Portal>
      </Select.Root>
    </div>
  );
}

function IconToggle({
  label,
  icon,
  onClick,
  on,
  disabled,
}: {
  label: string;
  icon: React.ReactNode;
  onClick: () => void;
  on?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={on}
      disabled={disabled}
      onClick={onClick}
      className={iconButtonClasses({ className: "hover:bg-paper" })}
    >
      {icon}
    </button>
  );
}
