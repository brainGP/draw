/**
 * What people are told when a canvas can't be added: shared by the server's errors and the
 * pages, so both say the same thing. Pure (no I/O); safe in the browser.
 *
 * After a downgrade someone can have more canvases than their plan allows. Everything they
 * have stays; only adding one (new, duplicate, or restored from "Recently deleted") needs a
 * free slot, so the advice names how many to delete instead of a flat "delete one".
 */

/** Canvases to delete before one more fits (at least 1). */
export function canvasesToFree(used: number, limit: number): number {
  return Math.max(1, used - limit + 1);
}

const canvases = (n: number) => (n === 1 ? "1 canvas" : `${n} canvases`);

/** Why "New canvas" is unavailable, or null when there is room. */
export function canvasLimitHint(used: number, limit: number): string | null {
  if (used < limit) return null;
  if (used === limit) {
    return `You've reached the limit of ${limit} canvases. Delete a canvas to make room for a new one.`;
  }
  return `You have ${used} canvases and your plan allows ${limit}. They all stay, but a new one needs room: delete ${canvases(canvasesToFree(used, limit))} first.`;
}

/**
 * Why a canvas can't come back from "Recently deleted" yet. `keptUntil` is the formatted day
 * it stays in the bin until (at least), when known.
 */
export function restoreBlockedMessage(used: number, limit: number, keptUntil?: string): string {
  const head = `Restoring needs a free canvas slot, and you're using ${used} of ${limit}. Delete ${canvases(canvasesToFree(used, limit))} first, then restore this one.`;
  return keptUntil
    ? `${head} It stays in Recently deleted until at least ${keptUntil}; after that it can be deleted for good.`
    : head;
}
