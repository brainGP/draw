import * as Y from "yjs";
import { inspectDocumentState } from "@drawtogether/engine";
import { validateCanvasChange } from "./canvas-validation";

/**
 * Counting layers on the server, exactly as the engine does (`YDocStore.layerIds()`,
 * packages/engine/src/doc/store.ts): the distinct ids in the root `layerOrder` array that
 * have a layer map in the root `layers` map whose `deleted` flag isn't `true`. Only items
 * that are integrated count; changes still waiting on a missing earlier change don't.
 * Malformed structures are refused rather than silently excluded from the count.
 */
export function liveLayerCount(doc: Y.Doc): number {
  // Materialize absent optional roots in a disposable copy, never in the caller's document.
  const result = inspectDocumentState(Y.encodeStateAsUpdate(doc), { allowEmpty: true });
  if (result.status !== "valid") throw new Error("Cannot count an invalid canvas");
  return result.layers;
}

/**
 * Live layers of `state` (a stored canvas; null or empty for none yet), and of `state` with
 * `update` merged in. The baseline is validated before the update; it cannot be repaired by
 * an ordinary save. Pending dependency activation is included in the resulting count.
 */
export function layersBeforeAfter(
  state: Uint8Array | null,
  update: Uint8Array,
): { before: number; after: number } {
  return validateCanvasChange(state, update);
}

/** Live layers of a whole canvas given as one update. */
export function layersOf(state: Uint8Array): number {
  const result = inspectDocumentState(state, { allowEmpty: true });
  if (result.status !== "valid") throw new Error("Cannot count an invalid canvas");
  return result.layers;
}
