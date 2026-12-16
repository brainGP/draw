import * as Y from "yjs";
import { BLOB_HASH_RE, BRUSH_HASH_RE } from "../core/hash";
import { validateBrushParams } from "../brush/params";
import {
  classifyOp,
  layerIdCheck,
  validateBlobRef,
  validateLayerProps,
  validateMeta,
} from "./schema";
import { SCHEMA_VERSION, type KnownOp } from "./types";
import { run } from "./validate";

/** No production resource defaults: F6 must measure and approve these separately. */
export type StructureLimits = {
  nodes?: number;
  depth?: number;
  stringChars?: number;
  binaryBytes?: number;
  operations?: number;
};

export type DocumentInspection = {
  status: "valid" | "invalid" | "unsupported" | "budget";
  layers: number;
  pending: boolean;
  knownOperations: number;
  /** Live records only; zero does not classify deleted/overwritten history. */
  unknownOperations: number;
  missingReferences: number;
  /** Tombstones exist, so live reads cannot establish that all retained content is safe. */
  historyUnassessable: boolean;
  /** Readability alone never proves emptiness. Preserve uncertain content byte-for-byte. */
  emptyCleanup: "empty" | "drawing" | "preserve";
  /** One bounded, schema-owned path/code; never user values or names. */
  issue?: { path: string; code: string };
};

const ROOTS = new Set(["meta", "layerOrder", "layers", "brushes", "blobs"]);

/**
 * Use the exported snapshot APIs, not Item/content/parent internals. A snapshot's delete
 * set records both explicit deletions and map overwrites, including GC tombstones. Compare
 * against the same state vector with an empty delete set. This is evidence of history,
 * NOT a reconstruction/classification of every historical value: concurrent map versions
 * and removed containers are not all visible through live iteration (or one old snapshot).
 *
 * Until there is a separately proven historical classifier, preserve ANY such history,
 * even if all live records are known. Do not guess from opIds or silently GC known-looking
 * tombstones. Pending/unintegrated history is protected separately by `pending`.
 */
function hasUnassessableHistory(doc: Y.Doc): boolean {
  const snapshot = Y.snapshot(doc);
  return !Y.equalSnapshots(snapshot, Y.createSnapshot(Y.emptySnapshot.ds, snapshot.sv));
}

/** Predeclare root types: decoded Yjs updates alone do not declare map vs array roots. */
export function createInspectionDoc(): Y.Doc {
  const doc = new Y.Doc({ gc: false });
  doc.getMap("meta");
  doc.getArray("layerOrder");
  doc.getMap("layers");
  doc.getMap("brushes");
  doc.getMap("blobs");
  return doc;
}

/**
 * Read-only inspection of integrated state. Pending structs/deletes are preserved and must
 * be checked again whenever dependencies arrive. Never repairs, reorders or removes data.
 * Counts live layers only after all present containers/records have passed validation.
 */
export function inspectDocument(
  doc: Y.Doc,
  options: { allowEmpty?: boolean; limits?: StructureLimits } = {},
): DocumentInspection {
  const result: DocumentInspection = {
    status: "valid",
    layers: 0,
    pending: !!(doc.store.pendingStructs || doc.store.pendingDs),
    knownOperations: 0,
    unknownOperations: 0,
    missingReferences: 0,
    historyUnassessable: hasUnassessableHistory(doc),
    emptyCleanup: "preserve",
  };
  const fail = (path: string, code: string, status: DocumentInspection["status"] = "invalid") => {
    result.status = status;
    result.issue = { path, code };
    return result;
  };
  const limits = options.limits;
  let nodes = 0;
  let chars = 0;
  let binaries = 0;
  let operations = 0;
  const within = (value: number, max: number | undefined) => max === undefined || value <= max;
  // Iterative traversal avoids recursive inspection of opaque forward-compatible records.
  const plain = (value: unknown): boolean => {
    const stack = [{ value, depth: 0 }];
    const seen = new Set<object>();
    while (stack.length) {
      const item = stack.pop()!;
      if (!within(++nodes, limits?.nodes) || !within(item.depth, limits?.depth)) {
        fail("document", "TRAVERSAL_LIMIT", "budget");
        return false;
      }
      const v = item.value;
      if (v === null || v === undefined || typeof v === "boolean") continue;
      if (typeof v === "number") {
        if (!Number.isFinite(v)) return false;
      } else if (typeof v === "string") {
        chars += v.length;
        if (!within(chars, limits?.stringChars)) {
          fail("document", "STRING_LIMIT", "budget");
          return false;
        }
      } else if (v instanceof Uint8Array) {
        binaries += v.byteLength;
        if (!within(binaries, limits?.binaryBytes)) {
          fail("document", "BINARY_LIMIT", "budget");
          return false;
        }
      } else if (typeof v === "object") {
        if (seen.has(v)) return false;
        seen.add(v);
        if (
          !Array.isArray(v) &&
          Object.getPrototypeOf(v) !== Object.prototype &&
          Object.getPrototypeOf(v) !== null
        )
          return false;
        for (const [key, child] of Object.entries(v)) {
          chars += key.length;
          if (!within(chars, limits?.stringChars)) {
            fail("document", "STRING_LIMIT", "budget");
            return false;
          }
          stack.push({ value: child, depth: item.depth + 1 });
        }
      } else return false;
    }
    return true;
  };
  const recordFailure = (path: string) =>
    result.status === "budget" ? result : fail(path, "INVALID_RECORD");
  // A Y.Map must not hide live sequence content; an array must not hide live map keys.
  const map = (v: unknown): v is Y.Map<unknown> => {
    if (!(v instanceof Y.Map)) return false;
    for (let item = v._start; item; item = item.right) if (!item.deleted) return false;
    return true;
  };
  const array = (v: unknown): v is Y.Array<unknown> =>
    v instanceof Y.Array && [...v._map.values()].every((item) => item.deleted);

  const meta = doc.share.get("meta");
  // A future schema is unsupported, not an invitation to normalize it into this schema.
  if (meta instanceof Y.Map) {
    const version = meta.get("schemaVersion");
    if (typeof version === "number" && Number.isInteger(version) && version > SCHEMA_VERSION) {
      return fail("meta.schemaVersion", "NEWER_SCHEMA", "unsupported");
    }
  }
  for (const key of doc.share.keys()) if (!ROOTS.has(key)) return fail("roots", "UNKNOWN_ROOT");
  const order = doc.share.get("layerOrder");
  const layers = doc.share.get("layers");
  const brushes = doc.share.get("brushes");
  const blobs = doc.share.get("blobs");
  if (!map(meta) || !array(order) || !map(layers) || !map(brushes) || !map(blobs)) {
    return fail("roots", "INVALID_CONTAINER");
  }
  if (
    options.allowEmpty &&
    meta.size === 0 &&
    order.length === 0 &&
    layers.size === 0 &&
    brushes.size === 0 &&
    blobs.size === 0
  ) {
    if (!result.pending && !result.historyUnassessable) result.emptyCleanup = "empty";
    return result;
  }
  const metadata = Object.fromEntries(meta.entries());
  if (!plain(metadata) || !validateMeta(metadata).ok) return recordFailure("meta");

  for (const [hash, params] of brushes.entries()) {
    if (!BRUSH_HASH_RE.test(hash) || !plain(params) || !validateBrushParams(params).ok) {
      return recordFailure("brushes");
    }
  }
  for (const [hash, ref] of blobs.entries()) {
    if (!BLOB_HASH_RE.test(hash) || !plain(ref) || !validateBlobRef(ref).ok) {
      return recordFailure("blobs");
    }
  }
  for (const [id, layer] of layers.entries()) {
    if (!plain(id)) return recordFailure("layers");
    if (!run(layerIdCheck, id).ok || !map(layer)) return fail("layers", "INVALID_LAYER");
    const props = Object.fromEntries([...layer.entries()].filter(([key]) => key !== "ops"));
    if (!plain(props) || !validateLayerProps(props).ok) return recordFailure("layers.properties");
    const ops = layer.get("ops");
    if (!array(ops)) return fail("layers.ops", "INVALID_CONTAINER");
    for (const op of ops) {
      if (!within(++operations, limits?.operations)) {
        return fail("layers.ops", "OPERATION_LIMIT", "budget");
      }
      if (!plain(op)) return recordFailure("layers.ops");
      const cls = classifyOp(op).cls;
      if (cls === "invalid") return fail("layers.ops", "INVALID_OPERATION");
      if (cls === "unknown") result.unknownOperations++;
      else {
        result.knownOperations++;
        const record = op as KnownOp;
        if (record.k === "stroke" && !brushes.has(record.brush)) result.missingReferences++;
        const refs = [record.clip];
        if (record.k === "text") refs.push(record.raster);
        if (record.k === "fill") refs.push(record.patch);
        if (record.k === "raster") {
          refs.push(record.place?.patch);
          if (record.erase && "mask" in record.erase) refs.push(record.erase.mask);
        }
        for (const hash of refs) if (hash && !blobs.has(hash)) result.missingReferences++;
      }
    }
  }
  const seen = new Set<string>();
  for (const id of order) {
    if (!plain(id)) return recordFailure("layerOrder");
    if (typeof id !== "string" || !run(layerIdCheck, id).ok)
      return fail("layerOrder", "INVALID_ID");
    if (seen.has(id)) continue;
    seen.add(id);
    const layer = layers.get(id) as Y.Map<unknown> | undefined;
    if (!layer) result.missingReferences++;
    else if (layer.get("deleted") === false) result.layers++;
  }
  if (
    !result.pending &&
    !result.historyUnassessable &&
    result.unknownOperations === 0 &&
    result.missingReferences === 0
  ) {
    // Unused assets can contain artwork too; absence of operations is insufficient.
    result.emptyCleanup =
      result.knownOperations > 0
        ? "drawing"
        : brushes.size === 0 && blobs.size === 0
          ? "empty"
          : "preserve";
  }
  return result;
}

/** Applies only to a disposable document, so rejected bytes never reach a live engine. */
export function inspectDocumentState(
  state: Uint8Array,
  options: { allowEmpty?: boolean; limits?: StructureLimits } = {},
): DocumentInspection {
  const doc = createInspectionDoc();
  try {
    Y.applyUpdate(doc, state);
    return inspectDocument(doc, options);
  } catch {
    return {
      status: "invalid",
      layers: 0,
      pending: false,
      knownOperations: 0,
      unknownOperations: 0,
      missingReferences: 0,
      historyUnassessable: true,
      emptyCleanup: "preserve",
      issue: { path: "document", code: "INVALID_ENCODING" },
    };
  } finally {
    doc.destroy();
  }
}
