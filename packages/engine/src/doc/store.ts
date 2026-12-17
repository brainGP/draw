import * as Y from "yjs";
import { newId } from "../core/id";
import { canonicalBrush, hashBrush, validateBrushParams, type BrushParams } from "../brush/params";
import {
  classifyOp,
  layerIdCheck,
  LIMITS,
  validateBlobRef,
  validateLayerProps,
  validateMeta,
  validateOp,
  type OpClass,
} from "./schema";
import {
  SCHEMA_VERSION,
  type BlendMode,
  type BlobRef,
  type DocMeta,
  type KnownOp,
  type LayerProps,
  type LayerView,
  type OpRecord,
} from "./types";
import { run } from "./validate";

/**
 * DocStore (docs/DRAWING_ENGINE_DESIGN.md §4.9) backed by Yjs (docs/DRAWING_DOCUMENT_FORMAT.md §2).
 *
 * - Pure document state: no rendering, input, camera or UI state lives here.
 * - Every `transact("local", …)` is exactly one undo step (UndoManager, captureTimeout 0,
 *   tracking only the LOCAL origin), so other origins (migration, remote, persistence) are
 *   never undone by this user.
 * - Ops are immutable plain records in canonical render order; unknown records from newer
 *   clients are preserved untouched.
 */

export type Origin = "local" | "migration" | "remote";
/** Yjs origins are compared by identity; these singletons are what the UndoManager tracks. */
const ORIGINS: Record<Origin, object> = {
  local: { origin: "local" },
  migration: { origin: "migration" },
  remote: { origin: "remote" },
};

export const UNDO_DEPTH = 200;
export const DEFAULT_LAYER_ID = "L1";

export type DocChange =
  | { type: "opsChanged"; layerId: string; local: boolean }
  | { type: "layersChanged"; local: boolean }
  | { type: "metaChanged"; local: boolean }
  /**
   * The undo/redo stacks changed. Separate from the change events because Yjs runs
   * observers before the UndoManager records the step: during `opsChanged` for a first
   * stroke, `canUndo()` is still false.
   */
  | { type: "historyChanged"; local: true };
type DocEventType = DocChange["type"];

export class DocReadOnlyError extends Error {
  constructor(
    message = "This canvas was saved by a newer version of CanvasTogether; update the app to edit it.",
  ) {
    super(message);
    this.name = "DocReadOnlyError";
  }
}

export class DocValidationError extends Error {
  constructor(
    message: string,
    readonly errors: string[] = [],
  ) {
    super(errors.length ? `${message}: ${errors.join("; ")}` : message);
    this.name = "DocValidationError";
  }
}

/** A brush config whose hash has been computed (hashing is async; transactions are sync). */
export type PreparedBrush = { readonly hash: string; readonly params: BrushParams };

export async function prepareBrush(params: BrushParams): Promise<PreparedBrush> {
  const canonical = canonicalBrush(params);
  return Object.freeze({ hash: await hashBrush(canonical), params: canonical });
}

export type NewLayer = {
  id?: string;
  name: string;
  createdBy: string;
  createdAt?: number;
  kind?: "image";
};
export type LayerPatch = Partial<
  Pick<LayerProps, "name" | "visible" | "opacity" | "blend" | "locked" | "alphaLocked">
>;

export interface DocTx {
  addLayer(layer: NewLayer, index?: number): string;
  updateLayer(id: string, patch: LayerPatch): void;
  deleteLayer(id: string): void;
  moveLayer(id: string, toIndex: number): void;
  /** Appends an op; a stroke's brush must already be interned or be passed in `brush`. */
  addOp(layerId: string, op: KnownOp, opts?: { brush?: PreparedBrush }): void;
  removeOp(layerId: string, opId: string): void;
  /**
   * Swaps an op for a new one in the same place in the layer's order (ops are immutable: an
   * edit is a delete plus an insert, doc §4.2). A stroke's new brush goes in `brush`.
   */
  replaceOp(layerId: string, opId: string, op: KnownOp, opts?: { brush?: PreparedBrush }): void;
  putBlobRef(hash: string, ref: BlobRef): void;
}

export type AuditEntry = {
  layerId: string;
  index: number;
  id: unknown;
  cls: OpClass;
  errors: string[];
};

const LAYER_PROP_KEYS = [
  "name",
  "visible",
  "opacity",
  "blend",
  "locked",
  "alphaLocked",
  "deleted",
  "createdBy",
  "createdAt",
  "kind",
] as const;

const REQUIRED_LAYER_FIELDS = new Set<string>([
  ...LAYER_PROP_KEYS.filter((key) => key !== "kind"),
  "ops",
]);

export class YDocStore {
  readonly doc: Y.Doc;
  private readonly metaMap: Y.Map<unknown>;
  private readonly layerOrder: Y.Array<string>;
  private readonly layersMap: Y.Map<Y.Map<unknown>>;
  private readonly brushesMap: Y.Map<BrushParams>;
  private readonly blobsMap: Y.Map<BlobRef>;
  private readonly undoManager: Y.UndoManager;
  private readonly listeners = new Map<DocEventType, Set<(e: DocChange) => void>>();
  private readonly subscriptions = new Set<() => void>();

  constructor(doc: Y.Doc = new Y.Doc({ gc: true })) {
    this.doc = doc;
    this.metaMap = doc.getMap("meta");
    this.layerOrder = doc.getArray("layerOrder");
    this.layersMap = doc.getMap("layers");
    this.brushesMap = doc.getMap("brushes");
    this.blobsMap = doc.getMap("blobs");
    // Brushes and blobs are interned and immutable: never part of undo (doc §3).
    this.undoManager = new Y.UndoManager([this.layerOrder, this.layersMap], {
      trackedOrigins: new Set([ORIGINS.local]),
      captureTimeout: 0,
      // Yjs restores old values before deleting the undo step's insertions. With
      // concurrent map writes it may decline restoration to preserve remote changes,
      // yet still delete the current value. Required fields must never become absent.
      // A successful restoration has already marked that insertion deleted. Whole-layer
      // removals and operation-array edits remain undoable through their own items.
      deleteFilter: (item) =>
        item.deleted ||
        !(
          item.parent instanceof Y.Map &&
          item.parent.parent === this.layersMap &&
          item.parentSub !== null &&
          REQUIRED_LAYER_FIELDS.has(item.parentSub)
        ),
    });
    this.undoManager.on("stack-item-added", () => {
      const stack = this.undoManager.undoStack;
      if (stack.length > UNDO_DEPTH) stack.splice(0, stack.length - UNDO_DEPTH);
      this.emit({ type: "historyChanged", local: true });
    });
    this.undoManager.on("stack-item-popped", () =>
      this.emit({ type: "historyChanged", local: true }),
    );
    this.undoManager.on("stack-cleared", () => this.emit({ type: "historyChanged", local: true }));

    const onMeta: Parameters<typeof this.metaMap.observe>[0] = (e) =>
      this.emit({ type: "metaChanged", local: this.isLocal(e.transaction) });
    const onOrder: Parameters<typeof this.layerOrder.observe>[0] = (e) =>
      this.emit({ type: "layersChanged", local: this.isLocal(e.transaction) });
    const onLayers: Parameters<typeof this.layersMap.observeDeep>[0] = (events, tr) => {
      const local = this.isLocal(tr);
      let layers = false;
      const opsLayers = new Set<string>();
      for (const e of events) {
        const [layerId, key] = e.path as string[];
        if (layerId === undefined || key === undefined) layers = true; // layer added/removed or a prop changed
        if (key === "ops") opsLayers.add(layerId);
        else if (e.target === this.layersMap) {
          // Removing/adding a whole layer also changes its ops.
          for (const k of (e as Y.YMapEvent<unknown>).keysChanged) opsLayers.add(k);
        }
      }
      if (layers) this.emit({ type: "layersChanged", local });
      for (const id of opsLayers) this.emit({ type: "opsChanged", layerId: id, local });
    };
    this.metaMap.observe(onMeta);
    this.layerOrder.observe(onOrder);
    this.layersMap.observeDeep(onLayers);
    this.subscriptions.add(() => this.metaMap.unobserve(onMeta));
    this.subscriptions.add(() => this.layerOrder.unobserve(onOrder));
    this.subscriptions.add(() => this.layersMap.unobserveDeep(onLayers));
  }

  private isLocal(tr: Y.Transaction) {
    return tr.origin === ORIGINS.local || tr.origin === this.undoManager;
  }

  private emit(e: DocChange) {
    for (const cb of this.listeners.get(e.type) ?? []) cb(e);
  }

  on(type: DocEventType, cb: (e: DocChange) => void): () => void {
    let set = this.listeners.get(type);
    if (!set) this.listeners.set(type, (set = new Set()));
    set.add(cb);
    return () => set!.delete(cb);
  }

  /* ------------------------------------------------------------------ reads */

  get initialized(): boolean {
    return this.metaMap.has("schemaVersion");
  }

  get meta(): DocMeta | null {
    if (!this.initialized) return null;
    return this.metaMap.toJSON() as DocMeta;
  }

  /** A document from a newer schema opens read-only (doc §7). */
  get readOnly(): boolean {
    const v = this.metaMap.get("schemaVersion");
    return typeof v === "number" && v > SCHEMA_VERSION;
  }

  /**
   * Layer ids bottom → top. Duplicates from concurrent moves are normalized deterministically:
   * keep the first occurrence by array position (Realtime §5.5). Missing ids are skipped.
   */
  layerIds({ includeDeleted = false } = {}): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const id of this.layerOrder.toArray()) {
      if (seen.has(id)) continue;
      seen.add(id);
      const m = this.layersMap.get(id);
      if (!m || (!includeDeleted && m.get("deleted") === true)) continue;
      out.push(id);
    }
    return out;
  }

  layers(opts: { includeDeleted?: boolean } = {}): LayerView[] {
    return this.layerIds(opts).map((id) => this.layerView(id)!);
  }

  layer(id: string): LayerView | null {
    return this.layersMap.has(id) ? this.layerView(id) : null;
  }

  private layerView(id: string): LayerView | null {
    const m = this.layersMap.get(id);
    if (!m) return null;
    const props = Object.fromEntries(LAYER_PROP_KEYS.map((k) => [k, m.get(k)])) as LayerProps;
    return { id, ...props, opCount: (m.get("ops") as Y.Array<OpRecord>).length };
  }

  /** Ops of a layer in canonical render order, including unknown/invalid records (see audit). */
  ops(layerId: string): readonly OpRecord[] {
    const m = this.layersMap.get(layerId);
    return m ? (m.get("ops") as Y.Array<OpRecord>).toArray() : [];
  }

  /** True once any layer (deleted or not) holds at least one op: "artwork exists locally". */
  hasArtwork(): boolean {
    for (const m of this.layersMap.values())
      if ((m.get("ops") as Y.Array<OpRecord>).length > 0) return true;
    return false;
  }

  brush(hash: string): BrushParams | undefined {
    return this.brushesMap.get(hash);
  }

  brushCount(): number {
    return this.brushesMap.size;
  }

  blobRef(hash: string): BlobRef | undefined {
    return this.blobsMap.get(hash);
  }

  /** Every blob hash referenced by an op on any layer (deleted layers too: undo can restore them). */
  referencedBlobs(): Set<string> {
    const out = new Set<string>();
    const add = (h: unknown) => typeof h === "string" && out.add(h);
    for (const m of this.layersMap.values()) {
      for (const op of (m.get("ops") as Y.Array<OpRecord>).toArray() as Record<string, unknown>[]) {
        add(op.clip);
        add(op.raster);
        add(op.patch);
        const erase = op.erase as { mask?: unknown } | undefined;
        const place = op.place as { patch?: unknown } | undefined;
        add(erase?.mask);
        add(place?.patch);
      }
    }
    return out;
  }

  /** Load-time check (doc §9): every record classified; invalid ones are reported, never removed. */
  audit(): { known: number; unknown: number; invalid: AuditEntry[] } {
    let known = 0;
    let unknown = 0;
    const invalid: AuditEntry[] = [];
    for (const layerId of this.layerIds({ includeDeleted: true })) {
      this.ops(layerId).forEach((op, index) => {
        const { cls, errors } = classifyOp(op);
        if (cls === "known") known++;
        else if (cls === "unknown") unknown++;
        else invalid.push({ layerId, index, id: (op as { id?: unknown })?.id, cls, errors });
      });
    }
    return { known, unknown, invalid };
  }

  /* ----------------------------------------------------------------- writes */

  /**
   * Creates meta and the first layer from the project's settings (doc §8: the project record is
   * the source of truth until Phase 6). Origin "migration": not undoable. Idempotent, and
   * deterministic (fixed default layer id) so two devices initializing independently converge.
   */
  initialize(
    meta: Omit<DocMeta, "schemaVersion">,
    firstLayer: { name: string; createdBy: string },
  ): boolean {
    if (this.initialized) return false;
    const full: DocMeta = { schemaVersion: SCHEMA_VERSION, ...meta };
    const check = validateMeta(full);
    if (!check.ok) throw new DocValidationError("invalid canvas settings", check.errors);
    const tx = new TxImpl(this);
    tx.addLayer({
      id: DEFAULT_LAYER_ID,
      name: firstLayer.name,
      createdBy: firstLayer.createdBy,
      createdAt: full.createdAt,
    });
    this.doc.transact(() => {
      for (const [k, v] of Object.entries(full)) this.metaMap.set(k, v);
      tx.commit();
    }, ORIGINS.migration);
    return true;
  }

  /* ------------------------------------------------------------ sync (rooms) */

  /**
   * Applies a Yjs update received from the server (another participant's change). It uses
   * the "remote" origin: never part of this user's undo history, and allowed on read-only
   * stores (viewers still see live changes).
   */
  applyRemoteUpdate(update: Uint8Array): void {
    Y.applyUpdate(this.doc, update, ORIGINS.remote);
  }

  /** This copy's state vector: what it has, for asking the server for only what's missing. */
  encodeStateVector(): Uint8Array {
    return Y.encodeStateVector(this.doc);
  }

  /** Everything this copy has that a peer with state vector `sv` lacks (all of it without one). */
  encodeDiff(sv?: Uint8Array): Uint8Array {
    return Y.encodeStateAsUpdate(this.doc, sv);
  }

  /**
   * Every change to the document as a Yjs update. `remote` is true for updates that came
   * from `applyRemoteUpdate` (don't send those back).
   */
  onUpdate(cb: (update: Uint8Array, remote: boolean) => void): () => void {
    const h = (u: Uint8Array, origin: unknown) => cb(u, origin === ORIGINS.remote);
    this.doc.on("update", h);
    const off = () => {
      this.doc.off("update", h);
      this.subscriptions.delete(off);
    };
    this.subscriptions.add(off);
    return off;
  }

  /** Runs `fn` as one Yjs transaction. With origin "local" it becomes exactly one undo step. */
  transact(origin: Origin, fn: (tx: DocTx) => void): void {
    if (origin !== "migration" && this.readOnly) throw new DocReadOnlyError();
    if (!this.initialized && origin === "local")
      throw new DocValidationError("document is not initialized");
    const tx = new TxImpl(this);
    fn(tx); // validates and queues; throws before anything is written
    this.doc.transact(() => tx.commit(), ORIGINS[origin]);
  }

  undo(): boolean {
    if (this.readOnly) return false;
    return this.undoManager.undo() !== null;
  }

  redo(): boolean {
    if (this.readOnly) return false;
    return this.undoManager.redo() !== null;
  }

  canUndo() {
    return this.undoManager.canUndo();
  }

  canRedo() {
    return this.undoManager.canRedo();
  }

  /** Internal accessors for TxImpl and migrations. */
  get _types() {
    return {
      meta: this.metaMap,
      layerOrder: this.layerOrder,
      layers: this.layersMap,
      brushes: this.brushesMap,
      blobs: this.blobsMap,
    };
  }

  /** Runs a raw Yjs transaction with a given origin (used by migrations). */
  _transactRaw(origin: Origin, fn: () => void) {
    this.doc.transact(fn, ORIGINS[origin]);
  }

  destroy() {
    for (const off of this.subscriptions) off();
    this.subscriptions.clear();
    this.undoManager.destroy();
    this.listeners.clear();
  }
}

/**
 * Transaction API. The caller's function runs exactly once against this recorder: every call
 * is validated immediately against a simulated view of the document (including earlier calls
 * in the same transaction) and queued. Only if the whole function completes are the queued
 * changes applied, in one Yjs transaction. A validation error therefore never leaves a partial
 * change behind (Yjs has no rollback).
 */
class TxImpl implements DocTx {
  private readonly t: YDocStore["_types"];
  private readonly queue: (() => void)[] = [];
  private readonly layerState = new Map<string, LayerProps>(); // simulated props (touched layers)
  private readonly order: string[]; // simulated layerOrder
  private readonly opIds = new Map<string, Set<string>>(); // simulated op ids per touched layer
  private readonly brushes = new Set<string>(); // brushes interned in this transaction

  constructor(private readonly store: YDocStore) {
    this.t = store._types;
    this.order = this.t.layerOrder.toArray();
  }

  /** Applies the queued changes. Call inside a Yjs transaction. */
  commit() {
    for (const apply of this.queue) apply();
  }

  private props(id: string): LayerProps | null {
    const sim = this.layerState.get(id);
    if (sim) return sim;
    const m = this.t.layers.get(id);
    if (!m) return null;
    const p = Object.fromEntries(LAYER_PROP_KEYS.map((k) => [k, m.get(k)])) as LayerProps;
    this.layerState.set(id, p);
    return p;
  }

  private ids(layerId: string): Set<string> {
    let set = this.opIds.get(layerId);
    if (!set) {
      set = new Set(this.store.ops(layerId).map((o) => String((o as { id?: unknown }).id)));
      this.opIds.set(layerId, set);
    }
    return set;
  }

  private requireLayer(id: string, { writable = false } = {}): LayerProps {
    const p = this.props(id);
    if (!p) throw new DocValidationError(`unknown layer ${id}`);
    if (writable && p.deleted) throw new DocValidationError(`layer ${id} is deleted`);
    return p;
  }

  private layerMap(id: string) {
    return this.t.layers.get(id)!;
  }

  addLayer(layer: NewLayer, index?: number): string {
    const id = layer.id ?? newId();
    const idCheck = run(layerIdCheck, id);
    if (!idCheck.ok) throw new DocValidationError("invalid layer id", idCheck.errors);
    if (this.props(id)) throw new DocValidationError(`layer ${id} already exists`);
    const live = [...new Set(this.order)].filter((l) => this.props(l)?.deleted === false).length;
    if (live >= LIMITS.layers) {
      throw new DocValidationError(`a canvas can have at most ${LIMITS.layers} layers`);
    }
    const at = index ?? this.order.length;
    if (!Number.isInteger(at) || at < 0 || at > this.order.length) {
      throw new DocValidationError(`layer index ${index} out of range`);
    }
    const props: LayerProps = {
      name: layer.name,
      visible: true,
      opacity: 1,
      blend: "normal" as BlendMode,
      locked: false,
      alphaLocked: false,
      deleted: false,
      createdBy: layer.createdBy,
      createdAt: layer.createdAt ?? Date.now(),
      ...(layer.kind ? { kind: layer.kind } : {}),
    };
    const check = validateLayerProps(props);
    if (!check.ok) throw new DocValidationError("invalid layer", check.errors);
    this.layerState.set(id, props);
    this.opIds.set(id, new Set());
    this.order.splice(at, 0, id);
    this.queue.push(() => {
      const m = new Y.Map<unknown>();
      for (const [k, v] of Object.entries(props)) if (v !== undefined) m.set(k, v);
      m.set("ops", new Y.Array<OpRecord>());
      this.t.layers.set(id, m);
      this.t.layerOrder.insert(Math.min(at, this.t.layerOrder.length), [id]);
    });
    return id;
  }

  updateLayer(id: string, patch: LayerPatch): void {
    const current = this.requireLayer(id);
    const allowed = new Set(["name", "visible", "opacity", "blend", "locked", "alphaLocked"]);
    for (const k of Object.keys(patch))
      if (!allowed.has(k)) throw new DocValidationError(`cannot set layer.${k}`);
    const entries = Object.entries(patch).filter(([, v]) => v !== undefined);
    const next = { ...current, ...Object.fromEntries(entries) } as LayerProps;
    const check = validateLayerProps(next);
    if (!check.ok) throw new DocValidationError("invalid layer change", check.errors);
    this.layerState.set(id, next);
    this.queue.push(() => {
      const m = this.layerMap(id);
      for (const [k, v] of entries) m.set(k, v);
    });
  }

  deleteLayer(id: string): void {
    const current = this.requireLayer(id);
    this.layerState.set(id, { ...current, deleted: true });
    // Soft delete: undo and concurrent edits can restore it (doc §4.4).
    this.queue.push(() => this.layerMap(id).set("deleted", true));
  }

  moveLayer(id: string, toIndex: number): void {
    this.requireLayer(id);
    const from = this.order.indexOf(id);
    if (!Number.isInteger(toIndex) || toIndex < 0 || toIndex > this.order.length - 1) {
      throw new DocValidationError(`layer index ${toIndex} out of range`);
    }
    if (from === toIndex) return;
    this.order.splice(from, 1);
    this.order.splice(toIndex, 0, id);
    // Delete + insert in one transaction (Realtime §5.5).
    this.queue.push(() => {
      const i = this.t.layerOrder.toArray().indexOf(id);
      this.t.layerOrder.delete(i, 1);
      this.t.layerOrder.insert(toIndex, [id]);
    });
  }

  addOp(layerId: string, op: KnownOp, opts: { brush?: PreparedBrush } = {}): void {
    this.insertOp(layerId, op, opts, null);
  }

  replaceOp(
    layerId: string,
    opId: string,
    op: KnownOp,
    opts: { brush?: PreparedBrush } = {},
  ): void {
    this.requireLayer(layerId, { writable: true });
    const ids = this.ids(layerId);
    if (!ids.has(opId)) throw new DocValidationError(`op ${opId} not found`);
    if (op.id !== opId && ids.has(op.id))
      throw new DocValidationError(`op ${op.id} already exists`);
    ids.delete(opId);
    this.insertOp(layerId, op, opts, opId);
  }

  /** Validates and queues an op: appended, or put in the place of `replaces`. */
  private insertOp(
    layerId: string,
    op: KnownOp,
    opts: { brush?: PreparedBrush },
    replaces: string | null,
  ): void {
    this.requireLayer(layerId, { writable: true });
    const check = validateOp(op);
    if (!check.ok) throw new DocValidationError("invalid op", check.errors);
    const ids = this.ids(layerId);
    if (ids.has(op.id)) throw new DocValidationError(`op ${op.id} already exists`);
    let internBrush: PreparedBrush | null = null;
    if (op.k === "stroke") {
      const interned = this.t.brushes.has(op.brush) || this.brushes.has(op.brush);
      if (opts.brush) {
        if (opts.brush.hash !== op.brush)
          throw new DocValidationError("op.brush does not match the prepared brush");
        const b = validateBrushParams(opts.brush.params);
        if (!b.ok) throw new DocValidationError("invalid brush", b.errors);
        if (!interned) {
          if (this.t.brushes.size + this.brushes.size >= LIMITS.brushes) {
            throw new DocValidationError(`a canvas can intern at most ${LIMITS.brushes} brushes`);
          }
          internBrush = opts.brush;
          this.brushes.add(op.brush);
        }
      } else if (!interned) {
        throw new DocValidationError(`brush ${op.brush} is not interned; pass it with the op`);
      }
    } else if (opts.brush) {
      throw new DocValidationError("only stroke ops reference a brush");
    }
    ids.add(op.id);
    // Stored as an immutable record: a frozen shallow copy, so later mutation of the caller's
    // object can't make the local view diverge from what was persisted or synced.
    const record = Object.freeze({ ...op });
    this.queue.push(() => {
      if (internBrush && !this.t.brushes.has(internBrush.hash)) {
        this.t.brushes.set(internBrush.hash, internBrush.params); // interned once, never modified (doc §3)
      }
      const arr = this.layerMap(layerId).get("ops") as Y.Array<OpRecord>;
      if (replaces === null) {
        arr.push([record]);
        return;
      }
      const i = arr.toArray().findIndex((o) => (o as { id?: unknown }).id === replaces);
      if (i < 0) arr.push([record]);
      else {
        arr.delete(i, 1);
        arr.insert(i, [record]);
      }
    });
  }

  removeOp(layerId: string, opId: string): void {
    this.requireLayer(layerId);
    const ids = this.ids(layerId);
    if (!ids.has(opId)) throw new DocValidationError(`op ${opId} not found`);
    ids.delete(opId);
    this.queue.push(() => {
      const arr = this.layerMap(layerId).get("ops") as Y.Array<OpRecord>;
      const i = arr.toArray().findIndex((o) => (o as { id?: unknown }).id === opId);
      arr.delete(i, 1);
    });
  }

  putBlobRef(hash: string, ref: BlobRef): void {
    if (!/^[0-9a-f]{64}$/.test(hash)) throw new DocValidationError("invalid blob hash");
    const check = validateBlobRef(ref);
    if (!check.ok) throw new DocValidationError("invalid blob ref", check.errors);
    this.queue.push(() => {
      if (!this.t.blobs.has(hash)) this.t.blobs.set(hash, ref); // content-addressed: immutable once written
    });
  }
}

/** Convenience used by tests and tools: a store initialized from project settings. */
export function createDocStore(doc?: Y.Doc): YDocStore {
  return new YDocStore(doc);
}

export type { BrushParams };
