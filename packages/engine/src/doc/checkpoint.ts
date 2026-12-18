import * as Y from "yjs";
import { blobHash } from "../core/hash";
import { createInspectionDoc, inspectDocument } from "./structure";
import type { BlobRef, KnownOp } from "./types";

/** A new CRDT identity, never an update to apply to an existing document.
 * The caller MUST first preserve the source and atomically fence its old epoch.
 * This is only for an explicitly confirmed checkpoint, never automatic maintenance.
 */
export type EpochCheckpoint = {
  update: Uint8Array;
  layers: number;
  removedLayers: number;
  removedBlobs: number;
  removedBrushes: number;
};

export class CheckpointUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CheckpointUnavailableError";
  }
}

type LiveLayer = { props: Record<string, unknown>; ops: KnownOp[] };
type RenderInputs = {
  meta: Record<string, unknown>;
  order: string[];
  layers: Map<string, LiveLayer>;
  brushes: Map<string, unknown>;
  blobs: Map<string, BlobRef>;
};

function renderingInputs(doc: Y.Doc): RenderInputs {
  const layerMap = doc.getMap<Y.Map<unknown>>("layers");
  const layers = new Map<string, LiveLayer>();
  const brushIds = new Set<string>(),
    blobIds = new Set<string>();
  // Keep hidden, locked and even unordered non-deleted layers. Visibility is not reachability.
  for (const [id, layer] of layerMap) {
    if (layer.get("deleted") !== false) continue;
    const ops = (layer.get("ops") as Y.Array<KnownOp>).toArray();
    layers.set(id, { props: Object.fromEntries([...layer].filter(([key]) => key !== "ops")), ops });
    for (const op of ops) {
      if (op.k === "stroke") brushIds.add(op.brush);
      if (op.clip) blobIds.add(op.clip);
      if (op.k === "text") blobIds.add(op.raster);
      if (op.k === "fill") blobIds.add(op.patch);
      if (op.k === "raster") {
        if (op.place) blobIds.add(op.place.patch);
        if (op.erase && "mask" in op.erase) blobIds.add(op.erase.mask);
      }
    }
  }
  return {
    meta: Object.fromEntries(doc.getMap("meta")),
    order: doc
      .getArray<string>("layerOrder")
      .toArray()
      .filter((id) => layers.has(id)),
    layers,
    brushes: new Map([...brushIds].map((hash) => [hash, doc.getMap("brushes").get(hash)])),
    blobs: new Map([...blobIds].map((hash) => [hash, doc.getMap<BlobRef>("blobs").get(hash)!])),
  };
}

/** Compare all renderer inputs, including binary bytes; not the noncanonical Yjs encoding. */
function equal(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a instanceof Uint8Array || b instanceof Uint8Array) {
    return (
      a instanceof Uint8Array &&
      b instanceof Uint8Array &&
      a.length === b.length &&
      a.every((v, i) => v === b[i])
    );
  }
  if (a instanceof Map || b instanceof Map) {
    return (
      a instanceof Map &&
      b instanceof Map &&
      a.size === b.size &&
      [...a].every(([key, value]) => b.has(key) && equal(value, b.get(key)))
    );
  }
  if (Array.isArray(a) || Array.isArray(b))
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((v, i) => equal(v, b[i]))
    );
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  const left = a as Record<string, unknown>,
    right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every((key) => Object.hasOwn(right, key) && equal(left[key], right[key]))
  );
}

export async function prepareEpochCheckpoint(state: Uint8Array): Promise<EpochCheckpoint> {
  const source = createInspectionDoc(),
    target = createInspectionDoc();
  try {
    Y.applyUpdate(source, state);
    const before = inspectDocument(source);
    if (
      before.status !== "valid" ||
      before.pending ||
      before.unknownOperations ||
      before.missingReferences
    ) {
      throw new CheckpointUnavailableError(
        "This canvas has unsupported, pending or missing content. Its original data must be preserved.",
      );
    }
    const inputs = renderingInputs(source);
    for (const [hash, ref] of inputs.blobs) {
      if (!ref.inline || (await blobHash(ref.inline)) !== hash) {
        throw new CheckpointUnavailableError(
          "A required image is unavailable or fails its content hash. The original canvas is unchanged.",
        );
      }
    }
    target.transact(() => {
      for (const [key, value] of Object.entries(inputs.meta))
        target.getMap("meta").set(key, structuredClone(value));
      target.getArray<string>("layerOrder").insert(0, inputs.order);
      for (const [id, layer] of inputs.layers) {
        const map = new Y.Map<unknown>(),
          ops = new Y.Array<KnownOp>();
        for (const [key, value] of Object.entries(layer.props))
          map.set(key, structuredClone(value));
        ops.insert(
          0,
          layer.ops.map((op) => structuredClone(op)),
        );
        map.set("ops", ops);
        target.getMap("layers").set(id, map);
      }
      for (const [hash, params] of inputs.brushes)
        target.getMap("brushes").set(hash, structuredClone(params));
      for (const [hash, ref] of inputs.blobs)
        target.getMap("blobs").set(hash, structuredClone(ref));
    });
    const after = inspectDocument(target);
    if (
      after.status !== "valid" ||
      after.pending ||
      after.layers !== before.layers ||
      !equal(inputs, renderingInputs(target))
    ) {
      throw new CheckpointUnavailableError(
        "The checkpoint does not preserve all renderer inputs. The original canvas is unchanged.",
      );
    }
    return {
      update: Y.encodeStateAsUpdate(target),
      layers: after.layers,
      removedLayers: source.getMap("layers").size - inputs.layers.size,
      removedBlobs: source.getMap("blobs").size - inputs.blobs.size,
      removedBrushes: source.getMap("brushes").size - inputs.brushes.size,
    };
  } catch (error) {
    if (error instanceof CheckpointUnavailableError) throw error;
    throw new CheckpointUnavailableError(
      "This canvas cannot be checkpointed safely. Its original data is unchanged.",
    );
  } finally {
    source.destroy();
    target.destroy();
  }
}
