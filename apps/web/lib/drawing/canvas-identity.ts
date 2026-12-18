"use client";

/** Resolve generation before loading a secondary reader such as timelapse. Never
 * guess the latest generation from an old room DTO or silently retry a stale pull.
 */
export async function currentCanvasEpoch(projectId: string, signal?: AbortSignal): Promise<number> {
  const response = await fetch(`/api/projects/${projectId}`, {
    cache: "no-store",
    credentials: "same-origin",
    signal,
  });
  if (!response.ok) throw new Error("Couldn't load this canvas's current generation.");
  const value = (await response.json()) as { project?: { id?: unknown; canvasEpoch?: unknown } };
  const epoch = value.project?.canvasEpoch ?? 0;
  if (
    value.project?.id !== projectId ||
    typeof epoch !== "number" ||
    !Number.isSafeInteger(epoch) ||
    epoch < 0
  )
    throw new Error("Invalid canvas identity. Your saved artwork is unchanged.");
  return epoch;
}
