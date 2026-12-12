"use client";

import type * as Engine from "@drawtogether/engine";
import {
  ArrowLeftRight,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Eye,
  EyeOff,
  Lock,
  LockOpen,
  MoreHorizontal,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";
import { DropdownMenu, Select } from "radix-ui";
import { useRef, useState } from "react";
import { hex } from "@/lib/drawing/color";
import { MAX_LAYERS, type Studio, type StudioState } from "@/lib/drawing/studio";
import { cn } from "@/lib/utils";
import { ColorPicker } from "./color-picker";

export { hex };

export const menuContent =
  "z-50 min-w-48 rounded-[20px] bg-midnight p-1.5 text-paper origin-(--radix-dropdown-menu-content-transform-origin) data-[state=open]:animate-[pop-in_150ms_cubic-bezier(.2,.9,.3,1.15)] data-[state=closed]:animate-[pop-out_90ms_ease-in_both]";
export const menuItem =
  "flex h-10 cursor-default items-center gap-2.5 rounded-full px-3.5 text-[13px] font-semibold outline-none select-none data-highlighted:bg-paper/15 data-disabled:opacity-40";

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
    <section aria-label={title} className={cn("rounded-[28px] bg-paper p-4", className)}>
      <div className="mb-3 flex items-center justify-between gap-2 px-1">
        <h2 className="text-lg font-bold">{title}</h2>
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
}) {
  if (compact)
    return (
      <label className="flex min-w-0 flex-1 items-center gap-2">
        {/* Narrow phones: the value says enough; the name stays for screen readers. */}
        <span className="shrink-0 text-[12px] font-semibold text-dim max-[379px]:sr-only">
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
          className="dt-range w-full min-w-14"
        />
        <span className="w-12 shrink-0 text-right text-[12px] font-semibold tabular-nums">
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

const sizeToSlider = (s: number) => Math.round(Math.sqrt(s) * 100) / 100;

export function SizeSlider({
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
      label="Size"
      value={sizeToSlider(state.size)}
      min={1}
      max={Math.sqrt(500)}
      step={0.01}
      format={() => `${state.size} px`}
      onChange={(v) => studio.setSize(v * v)}
      disabled={state.readOnly}
      compact={compact}
    />
  );
}

export function OpacitySlider({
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
      label="Opacity"
      value={state.opacity}
      min={0.01}
      max={1}
      step={0.01}
      format={(v) => `${Math.round(v * 100)}%`}
      onChange={(v) => studio.setOpacity(v)}
      disabled={state.readOnly}
      compact={compact}
    />
  );
}

/* ------------------------------------------------------- brush presets */

/** Small original glyph per preset: a stroke whose shape hints at the brush. */
export function BrushGlyph({ id, light }: { id: Engine.BrushPresetId; light?: boolean }) {
  const w: Record<Engine.BrushPresetId, number> = {
    pencil: 1.5,
    ink: 2.5,
    marker: 5,
    blend: 5,
    airbrush: 6,
    "soft-eraser": 6,
    eraser: 4,
  };
  const erase = id === "eraser" || id === "soft-eraser";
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
          d="M2 10 C 6 2, 10 2, 12 7 S 18 12, 20 4"
          fill="none"
          stroke="url(#dt-blend-glyph)"
          strokeWidth={w[id]}
          strokeLinecap="round"
        />
      </svg>
    );
  return (
    <svg width="26" height="14" viewBox="0 0 22 14" aria-hidden className="shrink-0">
      <path
        d="M2 10 C 6 2, 10 2, 12 7 S 18 12, 20 4"
        fill="none"
        stroke={light ? "var(--paper)" : "var(--midnight)"}
        strokeWidth={w[id]}
        strokeLinecap="round"
        strokeDasharray={erase ? "2 3" : undefined}
        opacity={id === "airbrush" || id === "soft-eraser" ? 0.55 : 1}
      />
    </svg>
  );
}

/** The current brush as a dropdown: glyph + name; the list is grouped into paint and erase. */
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
  const group = (kind: "paint" | "erase") => presets.filter((p) => p.kind === kind);
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger
        disabled={state.readOnly || !preset}
        aria-label={`Brush: ${preset?.name ?? "loading"}`}
        data-testid="brush-menu"
        className="flex h-10 min-w-0 shrink-0 items-center gap-2 rounded-full bg-daylight pr-3 pl-3.5 text-[13px] font-semibold hover:bg-elev disabled:opacity-50"
      >
        {preset && <BrushGlyph id={preset.id} />}
        <span className="max-w-28 truncate">{preset?.name ?? "Brush"}</span>
        <ChevronDown size={14} aria-hidden className="shrink-0" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content sideOffset={8} align="start" className={menuContent}>
          {(["paint", "erase"] as const).map((kind, i) => (
            <DropdownMenu.Group key={kind}>
              {i > 0 && <DropdownMenu.Separator className="mx-2 my-1 h-px bg-paper/15" />}
              <DropdownMenu.Label className="px-3.5 pt-1.5 pb-1 text-[11px] font-semibold tracking-wide text-paper/60 uppercase">
                {kind === "paint" ? "Brushes" : "Erasers"}
              </DropdownMenu.Label>
              {group(kind).map((p) => (
                <DropdownMenu.Item
                  key={p.id}
                  className={menuItem}
                  onSelect={() => studio.setPreset(p.id)}
                  title={p.hint}
                >
                  <BrushGlyph id={p.id} light />
                  <span className="flex-1">{p.name}</span>
                  {current === p.id && <Check size={14} aria-hidden />}
                </DropdownMenu.Item>
              ))}
            </DropdownMenu.Group>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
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
        className="flex size-9 items-center justify-center rounded-full hover:bg-daylight disabled:opacity-40"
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
          <h2 className="text-lg font-bold">Colour</h2>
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

export function LayersPanel({ studio, state }: { studio: Studio; state: StudioState }) {
  const active = state.layers.find((l) => l.id === state.activeLayerId) ?? null;
  const full = state.layers.length >= MAX_LAYERS;
  const [renaming, setRenaming] = useState<string | null>(null);
  return (
    <PanelSlab
      title="Layers"
      action={
        <button
          type="button"
          onClick={() => studio.addLayer()}
          disabled={state.readOnly || full}
          title={full ? `Up to ${MAX_LAYERS} layers` : "Add a layer above the selected one"}
          className="flex h-9 items-center gap-1.5 rounded-full bg-grass px-3 text-[13px] font-semibold text-midnight disabled:opacity-50"
        >
          <Plus size={16} aria-hidden /> Add layer
        </button>
      }
    >
      <ul className="space-y-1" aria-label="Layer list" data-testid="layer-list">
        {state.layers.map((l, i) => {
          const selected = l.id === state.activeLayerId;
          return (
            <li
              key={l.id}
              data-testid="layer-row"
              data-selected={selected}
              className={cn(
                "flex items-center gap-0.5 rounded-2xl p-1",
                selected ? "bg-sky/30" : "hover:bg-daylight",
              )}
            >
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
                  onClick={() => studio.setActiveLayer(l.id)}
                  onDoubleClick={() => !state.readOnly && setRenaming(l.id)}
                  aria-pressed={selected}
                  className={cn(
                    "min-w-0 flex-1 truncate py-1.5 pl-1 text-left text-sm font-semibold",
                    !l.visible && "text-dim",
                  )}
                >
                  {l.name}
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
        className="flex size-9 shrink-0 items-center justify-center rounded-full hover:bg-paper disabled:opacity-30"
      >
        <MoreHorizontal size={16} />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="end" sideOffset={6} className={menuContent}>
          <DropdownMenu.Item className={menuItem} onSelect={onRename}>
            <Pencil size={15} aria-hidden /> Rename
          </DropdownMenu.Item>
          <DropdownMenu.Item
            className={menuItem}
            disabled={state.layers.length >= MAX_LAYERS}
            onSelect={() => studio.duplicateLayer(layer.id)}
          >
            <Copy size={15} aria-hidden /> Duplicate
          </DropdownMenu.Item>
          <DropdownMenu.Item
            className={menuItem}
            onSelect={() => studio.updateLayer(layer.id, { locked: !layer.locked })}
          >
            {layer.locked ? <LockOpen size={15} aria-hidden /> : <Lock size={15} aria-hidden />}
            {layer.locked ? "Unlock" : "Lock"}
          </DropdownMenu.Item>
          <DropdownMenu.Separator className="mx-2 my-1 h-px bg-paper/15" />
          <DropdownMenu.Item
            className={cn(menuItem, "text-[#ffb3a3]")}
            disabled={state.layers.length <= 1}
            onSelect={() => studio.deleteLayer(layer.id)}
          >
            <Trash2 size={15} aria-hidden /> Delete layer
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
          <Select.Content position="popper" sideOffset={6} className={menuContent}>
            <Select.Viewport>
              {BLENDS.map((b) => (
                <Select.Item key={b.id} value={b.id} className={menuItem}>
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
      className="flex size-9 shrink-0 items-center justify-center rounded-full text-fg hover:bg-paper disabled:opacity-30"
    >
      {icon}
    </button>
  );
}
