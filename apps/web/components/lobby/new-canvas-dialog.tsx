"use client";

import { useRouter } from "next/navigation";
import { useId, useMemo, useState } from "react";
import { ArrowLeftRight, Loader2 } from "lucide-react";
import { Switch } from "radix-ui";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { FieldError, Input, Label } from "@/components/ui/field";
import { useToast } from "@/components/ui/toast";
import { ApiError } from "@/lib/api/errors";
import { useCreateProject } from "@/lib/projects/client";
import {
  BACKGROUND_SWATCHES,
  CANVAS_MAX_PIXELS,
  CANVAS_MAX_SIDE,
  CANVAS_MIN_SIDE,
  CANVAS_PRESETS,
  DEFAULT_BACKGROUND,
  NAME_MAX,
  type CanvasPreset,
} from "@/lib/projects/constants";
import { CreateProjectInput } from "@/lib/projects/schemas";
import { cn } from "@/lib/utils";

type Group = CanvasPreset["group"] | "custom";
const GROUPS: { id: Group; label: string }[] = [
  { id: "square", label: "Square" },
  { id: "portrait", label: "Portrait" },
  { id: "landscape", label: "Landscape" },
  { id: "custom", label: "Custom" },
];

export function NewCanvasDialog({
  open,
  onOpenChange,
  atLimit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  atLimit: boolean;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title="New canvas"
        description="Choose a size and background. You can rename it any time."
        className="sm:max-w-lg"
      >
        {/* Remount on open so each dialog starts fresh. */}
        {open && <NewCanvasForm atLimit={atLimit} onDone={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  );
}

function NewCanvasForm({ atLimit, onDone }: { atLimit: boolean; onDone: () => void }) {
  const ids = { name: useId(), w: useId(), h: useId(), color: useId(), err: useId() };
  const router = useRouter();
  const toast = useToast();
  const create = useCreateProject();

  const [name, setName] = useState("Untitled canvas");
  const [group, setGroup] = useState<Group>("square");
  const [presetId, setPresetId] = useState<string | null>("square-2048");
  const [width, setWidth] = useState("2048");
  const [height, setHeight] = useState("2048");
  const [color, setColor] = useState(DEFAULT_BACKGROUND);
  const [transparent, setTransparent] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  const input = {
    name,
    canvasWidth: Number(width),
    canvasHeight: Number(height),
    backgroundColor: color,
    backgroundTransparent: transparent,
  };
  const parsed = CreateProjectInput.safeParse(input);
  const fieldErrors = useMemo(() => {
    const out: Record<string, string> = {};
    if (!parsed.success) for (const i of parsed.error.issues) out[String(i.path[0])] ??= i.message;
    return out;
  }, [parsed]);

  const choosePreset = (p: CanvasPreset) => {
    setPresetId(p.id);
    setWidth(String(p.width));
    setHeight(String(p.height));
  };
  const chooseGroup = (g: Group) => {
    setGroup(g);
    const first = CANVAS_PRESETS.find((p) => p.group === g);
    if (first) choosePreset(first);
    else setPresetId(null);
  };
  const swap = () => {
    setWidth(height);
    setHeight(width);
    setPresetId(null);
    setGroup("custom");
  };

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!parsed.success || atLimit) return;
    setServerError(null);
    try {
      const { project } = await create.mutateAsync(parsed.data);
      toast.success(`Created "${project.name}"`);
      onDone();
      router.push(`/canvas/${project.id}`);
    } catch (err) {
      setServerError(
        err instanceof ApiError ? err.message : "Could not create the canvas. Try again.",
      );
    }
  }

  const w = Number(width) || 1;
  const h = Number(height) || 1;
  const previewW = w >= h ? 100 : (100 * w) / h;
  const previewH = w >= h ? (100 * h) / w : 100;
  const megapixels = (w * h) / 1_000_000;
  const presets = CANVAS_PRESETS.filter((p) => p.group === group);

  return (
    <form onSubmit={submit} noValidate className="space-y-5">
      <div>
        <Label htmlFor={ids.name}>Name</Label>
        <Input
          id={ids.name}
          value={name}
          maxLength={NAME_MAX}
          autoFocus
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => setName(e.target.value)}
          aria-invalid={Boolean(fieldErrors.name)}
          aria-describedby={fieldErrors.name ? `${ids.name}-e` : undefined}
        />
        <FieldError id={`${ids.name}-e`}>{fieldErrors.name}</FieldError>
      </div>

      <fieldset>
        <legend className="mb-1.5 text-[13px] font-medium text-dim">Size</legend>
        <div
          role="tablist"
          aria-label="Canvas shape"
          className="grid grid-cols-4 gap-1 rounded-control bg-app p-1"
        >
          {GROUPS.map((g) => (
            <button
              key={g.id}
              type="button"
              role="tab"
              aria-selected={group === g.id}
              onClick={() => chooseGroup(g.id)}
              className={cn(
                "h-8 rounded-[5px] text-[13px] transition-colors",
                group === g.id ? "bg-elev font-medium text-fg shadow-sm" : "text-dim hover:text-fg",
              )}
            >
              {g.label}
            </button>
          ))}
        </div>

        {presets.length > 0 && (
          <div className="mt-2 grid grid-cols-2 gap-2">
            {presets.map((p) => (
              <button
                key={p.id}
                type="button"
                aria-pressed={presetId === p.id}
                onClick={() => choosePreset(p)}
                className={cn(
                  "rounded-control border px-3 py-2 text-left transition-colors",
                  presetId === p.id
                    ? "border-accent bg-accent/10"
                    : "border-line hover:border-dim/60",
                )}
              >
                <span className="block text-[13px] font-medium">{p.label}</span>
                <span className="block text-[12px] text-dim tabular-nums">
                  {p.width} × {p.height}
                </span>
              </button>
            ))}
          </div>
        )}

        <div className="mt-3 flex items-end gap-2">
          <div className="flex-1">
            <Label htmlFor={ids.w}>Width (px)</Label>
            <Input
              id={ids.w}
              inputMode="numeric"
              type="number"
              min={CANVAS_MIN_SIDE}
              max={CANVAS_MAX_SIDE}
              value={width}
              onChange={(e) => {
                setWidth(e.target.value);
                setPresetId(null);
                setGroup("custom");
              }}
              aria-invalid={Boolean(fieldErrors.canvasWidth)}
            />
          </div>
          <Button
            type="button"
            variant="ghost"
            size="md"
            aria-label="Swap width and height"
            onClick={swap}
            className="px-2.5"
          >
            <ArrowLeftRight size={16} />
          </Button>
          <div className="flex-1">
            <Label htmlFor={ids.h}>Height (px)</Label>
            <Input
              id={ids.h}
              inputMode="numeric"
              type="number"
              min={CANVAS_MIN_SIDE}
              max={CANVAS_MAX_SIDE}
              value={height}
              onChange={(e) => {
                setHeight(e.target.value);
                setPresetId(null);
                setGroup("custom");
              }}
              aria-invalid={Boolean(fieldErrors.canvasHeight)}
            />
          </div>
        </div>
        <FieldError id={`${ids.w}-e`}>
          {fieldErrors.canvasWidth ?? fieldErrors.canvasHeight}
        </FieldError>
        <p className="mt-1.5 text-[12px] text-dim">
          {CANVAS_MIN_SIDE}–{CANVAS_MAX_SIDE} px per side, up to {CANVAS_MAX_PIXELS / 1_000_000} MP
          · this canvas is {megapixels.toFixed(1)} MP
        </p>
      </fieldset>

      <fieldset>
        <legend className="mb-1.5 text-[13px] font-medium text-dim">Background</legend>
        <div className="flex gap-4">
          <div
            aria-hidden
            className="flex size-24 shrink-0 items-center justify-center rounded-control bg-app"
          >
            <div
              className={cn(
                "rounded-[2px] shadow-md ring-1 ring-white/10",
                transparent && "checkerboard",
              )}
              style={{
                width: `${previewW * 0.8}%`,
                height: `${previewH * 0.8}%`,
                backgroundColor: transparent ? undefined : color,
              }}
            />
          </div>
          <div className="min-w-0 flex-1 space-y-3">
            <div
              className="flex flex-wrap items-center gap-2"
              role="radiogroup"
              aria-label="Background color"
            >
              {BACKGROUND_SWATCHES.map((c) => (
                <button
                  key={c}
                  type="button"
                  role="radio"
                  aria-checked={!transparent && color === c}
                  aria-label={c}
                  disabled={transparent}
                  onClick={() => setColor(c)}
                  className={cn(
                    "size-7 rounded-full ring-1 ring-white/15 transition-shadow disabled:opacity-40",
                    !transparent &&
                      color === c &&
                      "ring-2 ring-accent ring-offset-2 ring-offset-panel",
                  )}
                  style={{ backgroundColor: c }}
                />
              ))}
              <label className="relative size-7 cursor-pointer overflow-hidden rounded-full bg-[conic-gradient(red,yellow,lime,cyan,blue,magenta,red)] ring-1 ring-white/15">
                <span className="sr-only">Custom color</span>
                <input
                  type="color"
                  value={color}
                  disabled={transparent}
                  onChange={(e) => setColor(e.target.value)}
                  className="absolute inset-0 cursor-pointer opacity-0"
                />
              </label>
            </div>
            <div className="flex items-center gap-2">
              <Label htmlFor={ids.color} className="mb-0 shrink-0">
                Hex
              </Label>
              <Input
                id={ids.color}
                value={color}
                disabled={transparent}
                spellCheck={false}
                onChange={(e) => setColor(e.target.value.trim())}
                aria-invalid={Boolean(fieldErrors.backgroundColor)}
                className="h-8 font-mono text-[13px]"
              />
            </div>
            <FieldError id={`${ids.color}-e`}>{fieldErrors.backgroundColor}</FieldError>
            <label className="flex cursor-pointer items-center justify-between gap-3 text-[13px]">
              <span>Transparent background</span>
              <Switch.Root
                checked={transparent}
                onCheckedChange={setTransparent}
                className="relative h-5 w-9 rounded-full bg-elev ring-1 ring-line transition-colors data-[state=checked]:bg-accent"
              >
                <Switch.Thumb className="block size-4 translate-x-0.5 rounded-full bg-white shadow transition-transform data-[state=checked]:translate-x-[18px]" />
              </Switch.Root>
            </label>
          </div>
        </div>
      </fieldset>

      {(serverError || atLimit) && (
        <p
          role="alert"
          id={ids.err}
          className="rounded-control border border-danger/40 bg-danger/10 p-3 text-[13px]"
        >
          {serverError ?? "You've reached the limit of 100 canvases. Delete one to create another."}
        </p>
      )}

      <div className="flex flex-col-reverse gap-2 pt-1 sm:flex-row sm:justify-end">
        <Button type="button" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" disabled={!parsed.success || atLimit || create.isPending}>
          {create.isPending && <Loader2 size={16} className="animate-spin" aria-hidden />}
          Create canvas
        </Button>
      </div>
    </form>
  );
}
