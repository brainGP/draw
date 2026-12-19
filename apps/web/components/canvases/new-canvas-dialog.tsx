"use client";

import { useRouter } from "@/lib/i18n/navigation";
import { useId, useMemo, useState } from "react";
import { ArrowLeftRight } from "lucide-react";
import { Switch } from "radix-ui";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { FieldError, Input, Label } from "@/components/ui/field";
import { useToast } from "@/components/ui/toast";
import { ApiError } from "@/lib/api/errors";
import { useCreateProject, useQuota } from "@/lib/projects/client";
import { canvasLimitHint } from "@/lib/projects/quota-copy";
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
import { Spinner } from "@/components/ui/spinner";
import { useCopy, useMessages } from "@/lib/i18n/client";
import { format } from "@/lib/i18n/format";
import { nameError } from "./project-dialogs";

type Group = CanvasPreset["group"] | "custom";
const GROUPS: Group[] = ["square", "portrait", "landscape", "custom"];

export function NewCanvasDialog({
  open,
  onOpenChange,
  atLimit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  atLimit: boolean;
}) {
  const t = useMessages().newCanvas;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={t.title} description={t.description} className="sm:max-w-lg">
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
  const quota = useQuota();
  const copy = useCopy();
  const t = copy.t.newCanvas;
  const limitHint = quota.data ? canvasLimitHint(quota.data.used, quota.data.limit, copy) : null;

  const [name, setName] = useState(t.defaultName);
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
    if (parsed.success) return out;
    // The schema's messages are English; say the same in the reader's language.
    for (const i of parsed.error.issues) {
      const field = String(i.path[0]);
      if (out[field]) continue;
      if (field === "name") out.name = nameError(input.name, copy.t.projects) ?? i.message;
      else if (field === "backgroundColor") out.backgroundColor = t.colorError;
      else if (i.code === "custom")
        out[field] = format(t.tooLarge, { maxMp: CANVAS_MAX_PIXELS / 1_000_000 });
      else out[field] = format(t.sideError, { min: CANVAS_MIN_SIDE, max: CANVAS_MAX_SIDE });
    }
    return out;
  }, [parsed, input.name, copy.t.projects, t]);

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
      toast.success(format(t.created, { name: project.name }));
      onDone();
      router.push(`/canvas/${project.id}`);
    } catch (err) {
      setServerError(err instanceof ApiError ? err.message : t.createFailed);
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
        <Label htmlFor={ids.name}>{copy.t.projects.name}</Label>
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
        <legend className="mb-2 text-sm font-semibold">{t.size}</legend>
        <div
          role="tablist"
          aria-label={t.shape}
          className="grid grid-cols-4 gap-1 rounded-full bg-elev p-1"
        >
          {GROUPS.map((g) => (
            <button
              key={g}
              type="button"
              role="tab"
              aria-selected={group === g}
              onClick={() => chooseGroup(g)}
              className={cn(
                "h-10 rounded-full text-[13px] font-semibold transition-colors",
                group === g ? "bg-midnight text-paper" : "text-dim hover:text-fg",
              )}
            >
              {t.groups[g]}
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
                  "rounded-[20px] px-4 py-3 text-left transition-colors",
                  presetId === p.id ? "bg-sunshine" : "bg-daylight hover:bg-elev",
                )}
              >
                <span className="block text-sm font-semibold">
                  {t.presets[p.id as keyof typeof t.presets] ?? p.label}
                </span>
                <span className="block text-[12px] text-fg/70 tabular-nums">
                  {p.width} × {p.height}
                </span>
              </button>
            ))}
          </div>
        )}

        <div className="mt-3 flex items-end gap-2">
          <div className="flex-1">
            <Label htmlFor={ids.w}>{t.width}</Label>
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
            aria-label={t.swap}
            onClick={swap}
            className="px-2.5"
          >
            <ArrowLeftRight size={16} />
          </Button>
          <div className="flex-1">
            <Label htmlFor={ids.h}>{t.height}</Label>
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
          {format(t.sizeHint, {
            min: CANVAS_MIN_SIDE,
            max: CANVAS_MAX_SIDE,
            maxMp: CANVAS_MAX_PIXELS / 1_000_000,
            mp: megapixels.toFixed(1),
          })}
        </p>
      </fieldset>

      <fieldset>
        <legend className="mb-1.5 text-[13px] font-medium text-dim">{t.background}</legend>
        <div className="flex gap-4">
          <div
            aria-hidden
            className="flex size-24 shrink-0 items-center justify-center rounded-panel bg-daylight"
          >
            <div
              className={cn("rounded-[4px] ring-2 ring-midnight/10", transparent && "checkerboard")}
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
              aria-label={t.backgroundColor}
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
                    "size-8 rounded-full ring-2 ring-midnight/10 transition-shadow disabled:opacity-40",
                    !transparent &&
                      color === c &&
                      "ring-[3px] ring-midnight ring-offset-2 ring-offset-paper",
                  )}
                  style={{ backgroundColor: c }}
                />
              ))}
              <label className="relative size-8 cursor-pointer overflow-hidden rounded-full bg-[conic-gradient(red,yellow,lime,cyan,blue,magenta,red)] ring-2 ring-midnight/10">
                <span className="sr-only">{t.customColor}</span>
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
                {t.hex}
              </Label>
              <Input
                id={ids.color}
                value={color}
                disabled={transparent}
                spellCheck={false}
                onChange={(e) => setColor(e.target.value.trim())}
                aria-invalid={Boolean(fieldErrors.backgroundColor)}
                className="h-10 font-mono text-[13px]"
              />
            </div>
            <FieldError id={`${ids.color}-e`}>{fieldErrors.backgroundColor}</FieldError>
            <label className="flex cursor-pointer items-center justify-between gap-3 text-sm font-semibold">
              <span>{t.transparent}</span>
              <Switch.Root
                checked={transparent}
                onCheckedChange={setTransparent}
                className="relative h-7 w-12 rounded-full bg-elev transition-colors data-[state=checked]:bg-grass"
              >
                <Switch.Thumb className="block size-5 translate-x-1 rounded-full bg-paper transition-transform data-[state=checked]:translate-x-6" />
              </Switch.Root>
            </label>
          </div>
        </div>
      </fieldset>

      {(serverError || atLimit) && (
        <p
          role="alert"
          id={ids.err}
          className="rounded-2xl bg-tangerine/20 p-4 text-sm font-medium"
        >
          {serverError ?? limitHint ?? t.atLimit}
        </p>
      )}

      <div className="flex flex-col-reverse gap-2 pt-1 sm:flex-row sm:justify-end">
        <Button type="button" variant="ghost" onClick={onDone}>
          {copy.t.common.cancel}
        </Button>
        <Button type="submit" disabled={!parsed.success || atLimit || create.isPending}>
          {create.isPending && <Spinner size={16} />}
          {t.create}
        </Button>
      </div>
    </form>
  );
}
