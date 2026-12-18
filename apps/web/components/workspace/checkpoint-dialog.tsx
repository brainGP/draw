"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import type { ProjectDTO } from "@/lib/projects/schemas";
import { downloadRecovery, exportLocalEpoch } from "@/lib/drawing/epoch-recovery";

type Preview = { epoch: number; revision: number; bytesBefore: number; bytesAfter: number };

/** A deliberate owner action, never an automatic retention/compaction operation. */
export function CheckpointDialog({ project }: { project: ProjectDTO }) {
  const [open, setOpen] = useState(false),
    [busy, setBusy] = useState(false);
  const [enabled, setEnabled] = useState(false),
    [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState<string | null>(null),
    [confirmed, setConfirmed] = useState(false);
  const epoch = project.canvasEpoch ?? 0;
  const owner = project.role === "owner";
  const [recoveryEpoch, setRecoveryEpoch] = useState(Math.max(0, epoch - 1));
  const [requestId] = useState(() => crypto.randomUUID());
  const path = `/api/projects/${project.id}/checkpoint`;
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Couldn't complete this action. Your saved artwork is unchanged.",
      );
    } finally {
      setBusy(false);
    }
  };
  const post = async (body: unknown) => {
    const response = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const value = await response.json();
    if (!response.ok) throw new Error(value.error?.message ?? "Checkpoint unavailable");
    return value;
  };
  return (
    <>
      <Button
        size="sm"
        variant="secondary"
        onClick={() => {
          setOpen(true);
          if (!owner) return;
          void run(async () => {
            const res = await fetch(path, { cache: "no-store" });
            if (!res.ok) throw new Error("Couldn't load checkpoint availability");
            const info = await res.json();
            setEnabled(info.enabled === true && info.epoch === epoch);
          });
        }}
      >
        Canvas history
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          title="Canvas generations"
          description="Keep the original history. Start a fresh generation only when you choose."
        >
          <div className="space-y-4 overflow-y-auto px-6 py-6 text-sm sm:px-8">
            <p>
              Checkpoint uses saved server artwork. Deleted layers and unreachable images are left
              out of the new generation. Hidden layers stay. Previous server bytes remain available
              for read-only recovery.
            </p>
            <p>
              Undo starts fresh. Old offline changes stay on their device and are never merged into
              the new generation. Download local recovery data before continuing, especially if a
              save failed.
            </p>
            <Button
              disabled={busy}
              variant="secondary"
              onClick={() =>
                void run(async () =>
                  downloadRecovery(
                    await exportLocalEpoch(project.id, epoch),
                    `canvas-${project.id}-local-epoch-${epoch}.json`,
                  ),
                )
              }
            >
              Download this device’s generation {epoch}
            </Button>
            {owner && !enabled && (
              <p>
                Manual checkpoints are not enabled for this deployment. Existing artwork remains
                unchanged.
              </p>
            )}
            {owner && (
              <Button
                disabled={busy || !enabled}
                onClick={() =>
                  void run(async () => {
                    setPreview(await post({ epoch }));
                    setConfirmed(false);
                  })
                }
              >
                Preview checkpoint
              </Button>
            )}
            {preview && (
              <div className="space-y-3 rounded-2xl bg-paper p-4">
                <p>
                  Active stored history: {(preview.bytesBefore / 1_000_000).toFixed(2)} MB →{" "}
                  {(preview.bytesAfter / 1_000_000).toFixed(2)} MB. Original storage remains
                  retained separately.
                </p>
                <label className="flex gap-2">
                  <input
                    type="checkbox"
                    checked={confirmed}
                    onChange={(e) => setConfirmed(e.target.checked)}
                  />
                  I understand that undo restarts and old offline edits require separate recovery.
                </label>
                <Button
                  disabled={busy || !confirmed}
                  onClick={() =>
                    void run(async () => {
                      await post({
                        epoch,
                        revision: preview.revision,
                        requestId,
                        confirmResetUndo: true,
                      });
                      window.location.reload();
                    })
                  }
                >
                  Confirm new generation
                </Button>
              </div>
            )}
            {epoch > 0 && (
              <div className="space-y-3 border-t border-midnight/10 pt-4">
                <label>
                  Recovery generation{" "}
                  <input
                    type="number"
                    min={0}
                    max={epoch - 1}
                    value={recoveryEpoch}
                    onChange={(e) => setRecoveryEpoch(Number(e.target.value))}
                    className="ml-2 w-20 rounded-lg bg-paper px-2 py-1"
                  />
                </label>
                {owner && (
                  <Button
                    disabled={busy}
                    variant="secondary"
                    onClick={() =>
                      void run(async () => {
                        const res = await fetch(`${path}?epoch=${recoveryEpoch}`, {
                          cache: "no-store",
                        });
                        if (!res.ok)
                          throw new Error("Couldn't export the original server generation.");
                        downloadRecovery(
                          await res.json(),
                          `canvas-${project.id}-server-epoch-${recoveryEpoch}.json`,
                        );
                      })
                    }
                  >
                    Download server recovery
                  </Button>
                )}
                <Button
                  disabled={busy}
                  variant="secondary"
                  onClick={() =>
                    void run(async () =>
                      downloadRecovery(
                        await exportLocalEpoch(project.id, recoveryEpoch),
                        `canvas-${project.id}-local-epoch-${recoveryEpoch}.json`,
                      ),
                    )
                  }
                >
                  Download this device’s old recovery
                </Button>
              </div>
            )}
            {error && (
              <p role="alert" className="text-red-700">
                {error}
              </p>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
