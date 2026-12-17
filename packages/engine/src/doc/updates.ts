import * as Y from "yjs";

/** Measured merge fan-out, not a document-size or production admission budget. */
const MERGE_FAN_OUT = 64;

/** Lossless V1 update merging, including pending/deleted/opaque history.
 * Avoid a wide Yjs decoder list (repeatedly sorted/filtered while consuming structs).
 * Never integrate into a GC-enabled document to merge: that could discard history.
 */
export function mergeDocumentUpdates(updates: readonly Uint8Array[]): Uint8Array {
  let level = updates;
  while (level.length > MERGE_FAN_OUT) {
    const next: Uint8Array[] = [];
    for (let i = 0; i < level.length; i += MERGE_FAN_OUT)
      next.push(Y.mergeUpdates(level.slice(i, i + MERGE_FAN_OUT)));
    level = next;
  }
  return Y.mergeUpdates(level.slice());
}
