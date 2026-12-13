"use client";

import { useState } from "react";
import { Check, Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import type { ExportFormat, Studio } from "@/lib/drawing/studio";
import { cn } from "@/lib/utils";
import { Spinner } from "@/components/ui/spinner";
import { cardClasses } from "@/components/ui/card";

const FORMATS: { id: ExportFormat; label: string; note: string }[] = [
  { id: "png", label: "PNG", note: "Best quality, lossless" },
  { id: "jpeg", label: "JPEG", note: "Smaller file, great for sharing" },
  { id: "webp", label: "WebP", note: "Lossless and compact" },
];

/** A file name from the canvas name: letters, numbers and dashes. */
export function exportFileName(name: string, format: ExportFormat): string {
  const base =
    name
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/[^\p{L}\p{N}]+/gu, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "drawing";
  return `${base}.${format === "jpeg" ? "jpg" : format}`;
}

function formatBytes(n: number): string {
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * "Export": saves the drawing as an image file at full resolution (one image pixel per
 * canvas pixel), or at half size. Rendered by the engine in pieces, not a screenshot.
 */
export function ExportDialog({
  open,
  onOpenChange,
  studio,
  name,
  width,
  height,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  studio: Studio;
  name: string;
  width: number;
  height: number;
}) {
  const [format, setFormat] = useState<ExportFormat>("png");
  const [scale, setScale] = useState<1 | 0.5>(1);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Mounted when the dialog opens (see TopBar), so the preview is of the drawing as it is now.
  const [preview] = useState<string | null>(() => studio.previewImage(480));

  const download = async () => {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const out = await studio.exportImage({ format, scale });
      const url = URL.createObjectURL(out.blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = exportFileName(name, format);
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
      setDone(
        `Saved ${out.width}×${out.height} ${format.toUpperCase()} · ${formatBytes(out.blob.size)}` +
          (out.limited ? " (made smaller to fit this browser's limit)" : ""),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't export. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const sizes = [
    { id: 1 as const, label: "Full size", dims: `${width}×${height}`, note: "Recommended" },
    {
      id: 0.5 as const,
      label: "Half size",
      dims: `${Math.max(1, Math.floor(width / 2))}×${Math.max(1, Math.floor(height / 2))}`,
      note: "Smaller file",
    },
  ];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title="Export drawing"
        description="Save your drawing as an image, at the canvas's full resolution."
        className="sm:max-w-lg"
      >
        <div className="space-y-5" data-testid="export-dialog">
          <div
            className={cardClasses({
              tone: "daylight",
              radius: "panel",
              padding: "md",
              className: "flex justify-center",
            })}
          >
            {preview ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={preview}
                alt="Preview of your drawing"
                className="max-h-48 rounded-lg object-contain shadow-[0_1px_0_rgba(16,16,20,0.06)]"
              />
            ) : (
              <div className="h-32" aria-hidden />
            )}
          </div>

          <fieldset>
            <legend className="mb-2 text-[13px] font-semibold">Format</legend>
            <div className="grid grid-cols-3 gap-2" role="radiogroup">
              {FORMATS.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  role="radio"
                  aria-checked={format === f.id}
                  onClick={() => setFormat(f.id)}
                  className={cn(
                    "rounded-[18px] border-2 bg-daylight px-3 py-2.5 text-left transition-colors",
                    format === f.id ? "border-midnight" : "border-transparent hover:bg-elev",
                  )}
                >
                  <span className="block text-[14px] font-bold">{f.label}</span>
                  <span className="block text-[12px] leading-snug text-dim">{f.note}</span>
                </button>
              ))}
            </div>
          </fieldset>

          <fieldset>
            <legend className="mb-2 text-[13px] font-semibold">Size</legend>
            <div className="grid grid-cols-2 gap-2" role="radiogroup">
              {sizes.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  role="radio"
                  aria-checked={scale === s.id}
                  onClick={() => setScale(s.id)}
                  className={cn(
                    "rounded-[18px] border-2 bg-daylight px-3 py-2.5 text-left transition-colors",
                    scale === s.id ? "border-midnight" : "border-transparent hover:bg-elev",
                  )}
                >
                  <span className="block text-[14px] font-bold">
                    {s.label} <span className="font-normal text-dim tabular-nums">{s.dims}</span>
                  </span>
                  <span className="block text-[12px] text-dim">{s.note}</span>
                </button>
              ))}
            </div>
          </fieldset>

          {error && (
            <p
              role="alert"
              className="rounded-2xl bg-danger/10 p-3 text-[13px] font-semibold text-danger"
            >
              {error}
            </p>
          )}
          {done && (
            <p
              role="status"
              className="flex items-center gap-2 rounded-2xl bg-grass/25 p-3 text-[13px] font-semibold"
              data-testid="export-done"
            >
              <Check size={16} aria-hidden /> {done}
            </p>
          )}

          <div className="flex justify-end">
            <Button
              size="lg"
              onClick={() => void download()}
              disabled={busy}
              data-testid="export-download"
            >
              {busy ? <Spinner size={18} /> : <Download size={18} aria-hidden />}
              {busy ? "Preparing…" : "Download"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
