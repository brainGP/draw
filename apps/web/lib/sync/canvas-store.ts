import "server-only";
import { trusted, Types, type ClientSession } from "mongoose";
import * as Y from "yjs";
import {
  inspectDocumentState,
  mergeDocumentUpdates,
  prepareEpochCheckpoint,
} from "@drawtogether/engine";
import { ApiError } from "@/lib/api/errors";
import { gateOwner } from "@/lib/billing/gate";
import { entitlementsFor } from "@/lib/billing/entitlements";
import {
  LAYER_FLOOR,
  assertLayersAllowed,
  layerLimitError,
  ownerLayerLimit,
} from "@/lib/billing/layers";
import { connectDB } from "@/lib/db/connect";
import { CanvasDoc } from "@/models/CanvasDoc";
import { CanvasUpdate } from "@/models/CanvasUpdate";
import { Project } from "@/models/Project";
import { User } from "@/models/User";
import { MAX_CANVAS_RAW_BYTES, packState, unpackState, type StoredCodec } from "./codec";
import { runCanvasWrite } from "./canvas-write-guard";
import { initialCanvasUpdate } from "./init-doc";
import { layersBeforeAfter, layersOf } from "./layer-count";
import { validateStoredState } from "./canvas-validation";

/**
 * The canvas store: the only code that reads or writes stored canvas state, `canvasdocs`
 * (solo canvases) and `canvasupdates` (room canvases). Every write runs in a write context
 * (canvas-write-guard.ts) naming its category:
 *
 *   gated           saveSoloState, appendRoomUpdate, writeCanvasCopy: may add layers, so the
 *                   result is checked against the canvas owner's layer limit (lib/billing/layers.ts)
 *   fixed           seedRoomCanvases: server-made first state, exactly 1 layer
 *   non-increasing  compaction, archiveRoomCanvas, repackSoloCanvas: rewrite what is stored;
 *                   a runtime check refuses (writes nothing) if the result has more layers
 *   metadata        clearCanvasAuthor: author ids only, never canvas bytes
 *   delete          deleteCanvasState
 *
 * Layer checks (counts as the engine counts, lib/sync/layer-count.ts):
 *   Solo canvases: every save is counted exactly (the whole canvas is loaded to merge it
 *   anyway). A save that adds layers past the floor every plan allows takes the owner gate
 *   in a transaction and is refused above the owner's limit. Saves are serialized by the
 *   compare-and-swap on `rev`, so the count is of the exact state the save replaces.
 *   Room canvases: EVERY append takes the existing owner's gate, rechecks the canvas's
 *   identity and reads/validates/counts state inside that transaction attempt. There is no
 *   drawing-only exemption: an update may release previously pending structural content.
 *   Valid grandfathered canvases keep their content and accept non-increasing changes.
 *   Malformed baselines are read-only for separately approved recovery, never auto-repaired.
 *
 * Room history budget (F6): before any room append or rewrite unpacks and merges history,
 * the stored rows are counted and sized in the database (`roomHistorySize`). An append past
 * `ROOM_HISTORY_BUDGET` is refused with 413 CANVAS_HISTORY_TOO_LARGE and stores nothing. The
 * merged result is checked again, because packed rows expand. The values are provisional and
 * need owner approval for production; they bound one canvas, not aggregate concurrency across
 * canvases. Compaction and archive packing are checked against `ROOM_REWRITE_CEILING` instead,
 * a separate, higher limit: a rewrite runs once per canvas (not per stroke) and only shrinks
 * history, so a canvas over the append budget can still be compacted on read and packed by
 * maintenance, which may bring it back under the budget. Past the ceiling a rewrite is skipped.
 *
 * Update-path compaction: an append that leaves more than COMPACT_AT rows compacts the canvas
 * right after its own transaction commits (never inside it), and, when compaction declines,
 * tries again only every COMPACT_RETRY_EVERY rows, so a long live session doesn't wait for
 * someone to reopen the canvas and concurrent strokes don't all retry the same rewrite.
 */

/** A stored canvas must fit in one MongoDB document (16 MB) with room to spare. */
export const MAX_STORED_BYTES = 15_000_000;
/** Above this many stored updates, reading a canvas merges them into one. */
export const COMPACT_AT = 200;
/** A merged canvas larger than this stays in pieces (a document is at most 16 MB). */
const COMPACT_MAX_BYTES = 12_000_000;
/** After a declined update-path compaction, appends try again this many rows later. */
export const COMPACT_RETRY_EVERY = 50;

/**
 * Whole-history budget for one room canvas, checked before history is unpacked or merged.
 * Every append merges and validates the whole canvas, so its cost follows the total drawing,
 * not the row count (compaction cuts rows, not content). The `hostroom` F6 probe (8 players
 * on one host-owned canvas, M2, local MongoDB) measured append p99 61 ms at 0.07 MB stored,
 * 1.0 s at 1.8 MB and 5.2 s (max 7.5 s, heap peaks over 1 GB) at 3.3 MB. So stored bytes are
 * capped near 2 MB; `maxMergedBytes` bounds the merged Yjs update after packed rows expand, and
 * `maxRows` stays a backstop for histories that compaction declines.
 * PROVISIONAL (owner approval pending). Mutable only so tests can lower it; production code
 * never writes it. The real fix (validate only the incoming update) needs separate approval.
 */
export const ROOM_HISTORY_BUDGET = {
  maxRows: 10_000,
  maxStoredBytes: 2_000_000,
  maxMergedBytes: 3_000_000,
};

/** Experimental only. Measured 8 MB stroke fixtures decode to 12.77 MB; 16 MB
 * accommodates that document plus a maximum 1 MB append. This is a candidate,
 * not an approved production capacity. Keep the rollout off until the documented
 * mobile UI and accepted-update latency gates pass. Free defaults never change.
 */
export const PRO_ROOM_CAPACITY_CANDIDATE = Object.freeze({
  maxRows: 10_000,
  maxStoredBytes: 8_000_000,
  maxMergedBytes: 16_000_000,
});
export function roomAppendBudget(pro: boolean) {
  return pro && process.env.CANVAS_PRO_CAPACITY_ENABLED === "true"
    ? PRO_ROOM_CAPACITY_CANDIDATE
    : ROOM_HISTORY_BUDGET;
}

/**
 * Size ceiling for a room rewrite (compaction, archive packing), checked before history is
 * unpacked or merged. Deliberately separate from, and higher than, `ROOM_HISTORY_BUDGET`: with
 * the rewrite tied to the append budget, a canvas over it could never be compacted or packed
 * again, so it stayed over the budget for good. A rewrite merges once and only shrinks history,
 * so these are the pre-2 MB room limits; nothing rewritten can exceed `COMPACT_MAX_BYTES`.
 * Mutable only so tests can lower it; production code never writes it.
 */
export const ROOM_REWRITE_CEILING = {
  maxStoredBytes: 24_000_000,
  maxMergedBytes: 32_000_000,
};

type LeanUpdate = {
  _id: Types.ObjectId;
  epoch?: number;
  update: { buffer: ArrayBufferLike } | Uint8Array;
  opIds?: string[];
  /** A losslessly packed row: `update` is compressed (compaction or archive). */
  codec?: StoredCodec;
};

type StoredCanvas = { codec: StoredCodec; state: LeanUpdate["update"]; rev: number };

async function inTxn<T>(fn: (session: ClientSession) => Promise<T>): Promise<T> {
  const m = await connectDB();
  let result: T;
  await m.connection.transaction(async (session) => {
    result = await fn(session);
  });
  return result!;
}

/** A stored row's Yjs update: unpacked if it was packed into cold storage. */
function rowUpdate(r: LeanUpdate): Uint8Array | Promise<Uint8Array> {
  return r.codec ? unpackState(r.codec, bytesOf(r.update)) : bytesOf(r.update);
}

function bytesOf(u: LeanUpdate["update"]): Uint8Array {
  if (u instanceof Uint8Array) return u;
  // A BSON Binary from .lean(): the bytes are `buffer` up to `position`.
  const bin = u as { buffer: Uint8Array | ArrayBufferLike; position?: number };
  const b = bin.buffer instanceof Uint8Array ? bin.buffer : new Uint8Array(bin.buffer);
  return typeof bin.position === "number" ? b.subarray(0, bin.position) : b;
}

async function mergeRows(rows: LeanUpdate[]): Promise<Uint8Array> {
  try {
    const parts = await Promise.all(rows.map(rowUpdate));
    if (parts.length === 0) return Y.mergeUpdates([]);
    return mergeDocumentUpdates(parts);
  } catch {
    throw recoveryRequired();
  }
}

function recoveryRequired() {
  return new ApiError(
    409,
    "CANVAS_RECOVERY_REQUIRED",
    "This canvas needs recovery and is read-only. Its saved artwork is unchanged.",
  );
}

/** Row count and stored bytes of a room history, computed in the database (no bytes moved). */
async function roomHistorySize(
  projectId: Types.ObjectId,
  session?: ClientSession,
  knownEpoch?: number,
): Promise<{ rows: number; bytes: number }> {
  const epoch = knownEpoch ?? (await activeEpoch(projectId, session));
  const [size] = await CanvasUpdate.aggregate<{ rows: number; bytes: number }>([
    { $match: { projectId, ...epochFilter(epoch) } },
    { $group: { _id: null, rows: { $sum: 1 }, bytes: { $sum: { $binarySize: "$update" } } } },
  ]).session(session ?? null);
  return { rows: size?.rows ?? 0, bytes: size?.bytes ?? 0 };
}

function historyTooLarge() {
  return new ApiError(
    413,
    "CANVAS_HISTORY_TOO_LARGE",
    "This canvas has too much history to take more changes. Its saved artwork is unchanged.",
  );
}

/**
 * How full a room canvas's history is against `ROOM_HISTORY_BUDGET`: the largest of rows,
 * stored bytes and merged bytes as a share of their limit (1 = at the budget, more = over
 * it). Rounded down to hundredths: the client uses it only to warn people before the canvas
 * stops taking changes (lib/drawing/canvas-sync.ts `NEAR_FULL_AT`), never to refuse anything.
 */
export function historyUsed(
  size: { rows: number; bytes: number; mergedBytes: number },
  b = ROOM_HISTORY_BUDGET,
): number {
  const used = Math.max(
    size.rows / b.maxRows,
    size.bytes / b.maxStoredBytes,
    size.mergedBytes / b.maxMergedBytes,
  );
  // The small epsilon keeps exact shares (0.29 is 28.999… hundredths in floating point).
  return Math.floor(used * 100 + 1e-9) / 100;
}

/** `historyUsed` for a room canvas whose merged history (already read) is `mergedBytes`. */
export async function roomHistoryUsed(
  projectId: Types.ObjectId,
  mergedBytes: number,
): Promise<number> {
  const project = await Project.findById(projectId).select({ ownerId: 1 }).lean();
  const owner = project ? await User.findById(project.ownerId).select({ billing: 1 }).lean() : null;
  return historyUsed(
    { ...(await roomHistorySize(projectId)), mergedBytes },
    roomAppendBudget(entitlementsFor(owner?.billing, new Date()).pro),
  );
}

/** Refuses (before any unpack/merge) a history past the budget; `rows` counts the append. */
function assertHistoryWithinBudget(
  size: { rows: number; bytes: number },
  budget = ROOM_HISTORY_BUDGET,
) {
  if (size.rows > budget.maxRows || size.bytes > budget.maxStoredBytes) {
    throw historyTooLarge();
  }
}

/** Whether the append that left `rowsAfter` rows should compact afterwards. */
export function compactsAfterAppend(rowsAfter: number): boolean {
  return rowsAfter > COMPACT_AT && (rowsAfter - COMPACT_AT - 1) % COMPACT_RETRY_EVERY === 0;
}

function epochFilter(epoch: number) {
  return epoch === 0 ? { $or: [{ epoch: 0 }, { epoch: trusted({ $exists: false }) }] } : { epoch };
}

async function activeEpoch(projectId: Types.ObjectId, session?: ClientSession) {
  const project = await Project.findById(projectId)
    .select({ canvasEpoch: 1 })
    .session(session ?? null)
    .lean();
  return project?.canvasEpoch ?? 0;
}

export function epochMismatch() {
  return new ApiError(
    409,
    "CANVAS_EPOCH_CHANGED",
    "The owner started a new canvas generation. Your previous artwork and queued changes remain on this device. Reload to open the new generation; recover the previous one separately.",
  );
}

export async function assertCanvasEpoch(
  projectId: Types.ObjectId,
  expected: number,
  session?: ClientSession,
) {
  if ((await activeEpoch(projectId, session)) !== expected) throw epochMismatch();
}

async function roomRows(projectId: Types.ObjectId, session?: ClientSession, epoch?: number) {
  return CanvasUpdate.find({
    projectId,
    ...epochFilter(epoch ?? (await activeEpoch(projectId, session))),
  })
    .sort({ _id: 1 })
    .select({ update: 1, opIds: 1, codec: 1, roomId: 1, epoch: 1 })
    .session(session ?? null)
    .lean<(LeanUpdate & { roomId: Types.ObjectId | null })[]>();
}

/** All room append/rewrite transactions use this same owner write BEFORE reading history. */
async function gateRoomCanvas(
  ownerId: Types.ObjectId,
  projectId: Types.ObjectId,
  roomId: Types.ObjectId,
  session: ClientSession,
  allowDeleted = false,
) {
  const decision = await gateOwner(ownerId, session);
  if (!decision) throw ApiError.notFound("Canvas owner not found");
  const project = await Project.findOne({
    _id: projectId,
    ownerId,
    roomId,
    ...(allowDeleted ? {} : { deletedAt: null }),
  })
    .select({ canvasEpoch: 1 })
    .session(session)
    .lean();
  if (!project) throw ApiError.notFound("Canvas not found");
  return { ...decision, canvasEpoch: project.canvasEpoch ?? 0 };
}

/** Owner lookup is only a hint; identity and all state are checked again after the gate. */
async function roomRewrite<T>(
  projectId: Types.ObjectId,
  fn: (
    rows: Awaited<ReturnType<typeof roomRows>>,
    state: Uint8Array,
    session: ClientSession,
    roomId: Types.ObjectId,
  ) => Promise<T>,
): Promise<T | null> {
  const hint = await Project.findById(projectId)
    .select({ ownerId: 1, roomId: 1 })
    .lean<{ ownerId: Types.ObjectId; roomId?: Types.ObjectId | null }>();
  if (!hint?.roomId) return null;
  const roomId = hint.roomId;
  return inTxn(async (session) => {
    const decision = await gateRoomCanvas(hint.ownerId, projectId, roomId, session, true);
    // Rewrites only shrink history; skip (rather than refuse) one too large to merge safely.
    // The ceiling is not the append budget, so a canvas over the budget can still shrink.
    // A row-count overrun alone is exactly what compaction fixes, so it doesn't skip.
    const size = await roomHistorySize(projectId, session, decision.canvasEpoch);
    if (size.bytes > ROOM_REWRITE_CEILING.maxStoredBytes) return null;
    const rows = await roomRows(projectId, session, decision.canvasEpoch);
    const state = await mergeRows(rows);
    if (state.byteLength > ROOM_REWRITE_CEILING.maxMergedBytes) return null;
    if (rows.length) validateStoredState(state);
    if (rows.length && inspectDocumentState(state).emptyCleanup === "preserve") return null;
    return fn(rows, state, session, roomId);
  });
}

/** Refuses a rewrite that would show more layers than what it replaces (writes nothing). */
export function assertNoNewLayers(before: Uint8Array, after: Uint8Array, what: string) {
  if (before === after) return;
  const [b, a] = [layersOf(before), layersOf(after)];
  if (a > b) throw new Error(`${what}: the rewrite has ${a} layers, the canvas ${b}`);
}

/* ------------------------------------------------------------------ reads */

/** A solo canvas's server copy (raw Yjs update) and its revision, or null before its first save. */
export async function readSoloCanvas(projectId: Types.ObjectId, session?: ClientSession) {
  const row = await CanvasDoc.findById(projectId)
    .select({ codec: 1, state: 1, rev: 1 })
    .session(session ?? null)
    .lean<StoredCanvas>();
  if (!row) return null;
  let state: Uint8Array;
  try {
    state = await unpackState(row.codec, bytesOf(row.state));
  } catch {
    throw recoveryRequired();
  }
  validateStoredState(state);
  return { rev: row.rev, state };
}

/** A room canvas's stored updates, merged (and compacted once there are many). */
async function readRoomCanvas(project: { _id: unknown; roomId?: unknown }) {
  const rows = await roomRows(project._id as Types.ObjectId);
  const merged = await mergeRows(rows);
  if (rows.length) validateStoredState(merged);
  if (rows.length > COMPACT_AT) {
    await compactRoomCanvas(project._id as Types.ObjectId).catch((err) =>
      console.error("[sync] compaction skipped", err instanceof Error ? err.name : err),
    );
  }
  return merged;
}

/** The whole server copy of a canvas (room or solo), as one Yjs update; empty if none yet. */
export async function canvasState(project: {
  _id: unknown;
  roomId?: unknown;
}): Promise<Uint8Array> {
  if (project.roomId) return readRoomCanvas(project);
  return (await readSoloCanvas(project._id as Types.ObjectId))?.state ?? Y.mergeUpdates([]);
}

/** Maintenance admission only: never compacts or rewrites what it inspects. */
export async function assertCanvasReadable(projectId: Types.ObjectId): Promise<void> {
  const project = await Project.findById(projectId)
    .select({ roomId: 1 })
    .lean<{ roomId?: Types.ObjectId | null }>();
  if (!project) return;
  if (!project.roomId) {
    await readSoloCanvas(projectId);
    return;
  }
  const rows = await roomRows(projectId);
  if (rows.length) validateStoredState(await mergeRows(rows));
}

/**
 * Automatic retention decisions must also preserve readable but unaccounted-for content.
 * Pass the deletion transaction's `session` so the classification reads the same snapshot
 * as the delete that acts on it (lib/projects/service.ts `deleteProjectForGood`).
 */
export async function canvasCleanupStatus(
  projectId: Types.ObjectId,
  session?: ClientSession,
): Promise<"empty" | "drawing" | "preserve"> {
  const project = await Project.findById(projectId)
    .select({ roomId: 1 })
    .session(session ?? null)
    .lean<{ roomId?: Types.ObjectId | null }>();
  if (!project) return "preserve";
  // Explicitly retained recovery generations are never subject to automatic retention.
  if ((await activeEpoch(projectId, session)) > 0) return "preserve";
  if (project.roomId) return roomCanvasCleanupStatus(projectId, session);
  const current = await readSoloCanvas(projectId, session);
  return current ? inspectDocumentState(current.state).emptyCleanup : "empty";
}

/** Which of these op ids were ever stored on this room canvas. */
export async function knownRoomOpIds(
  projectId: unknown,
  ids: string[],
  epoch = 0,
): Promise<Set<string>> {
  return new Set(
    (await CanvasUpdate.distinct("opIds", {
      projectId: projectId as Types.ObjectId,
      ...epochFilter(epoch),
      opIds: trusted({ $in: ids }),
    })) as string[],
  );
}

/** Readable, known drawing and proven empty are deliberately different decisions. */
export async function roomCanvasCleanupStatus(
  projectId: Types.ObjectId,
  session?: ClientSession,
): Promise<"empty" | "drawing" | "preserve"> {
  if ((await activeEpoch(projectId, session)) > 0) return "preserve";
  const rows = await roomRows(projectId, session);
  if (!rows.length) return "empty";
  const state = await mergeRows(rows);
  const inspected = inspectDocumentState(state);
  if (inspected.status !== "valid") validateStoredState(state); // Recovery, never deletion.
  if (inspected.emptyCleanup === "preserve") return "preserve";
  // Retain evidence of drawing that has since been erased or garbage-collected.
  return rows.some((row) => (row.opIds?.length ?? 0) > 0) ? "drawing" : inspected.emptyCleanup;
}

/** Conservative compatibility predicate: uncertain content must never look empty. */
export async function roomCanvasHasDrawing(projectId: Types.ObjectId): Promise<boolean> {
  return (await roomCanvasCleanupStatus(projectId)) !== "empty";
}

/** Solo canvases untouched since `quietSince` that haven't been repacked since their last save. */
export async function quietSoloCanvasIds(opts: {
  quietSince: Date;
  exclude: Types.ObjectId[];
  limit: number;
}): Promise<Types.ObjectId[]> {
  const page: { _id: Types.ObjectId }[] = await CanvasDoc.find({
    packedAt: null,
    updatedAt: trusted({ $lt: opts.quietSince }),
    ...(opts.exclude.length ? { _id: trusted({ $nin: opts.exclude }) } : {}),
  })
    .limit(opts.limit)
    .select({ _id: 1 })
    .lean();
  return page.map((d) => d._id);
}

/* ------------------------------------------------------------ gated writes */

function tooBig() {
  return new ApiError(413, "PAYLOAD_TOO_LARGE", "This canvas is too big to save online");
}

/**
 * Saves a change to a solo canvas: merges it into the stored canvas and stores the result,
 * compressed. Compare-and-swap on `rev`: if another device saved in between, merge again.
 * Returns the new revision. Refuses (403 LAYER_LIMIT) a change that adds layers past the
 * owner's limit.
 */
export async function saveSoloState(a: {
  projectId: Types.ObjectId;
  ownerId: Types.ObjectId;
  userId: string;
  update: Uint8Array;
}): Promise<number> {
  return runCanvasWrite("gated", "saveSoloState", async () => {
    for (let attempt = 0; attempt < 10; attempt++) {
      // Lost a race: wait a little (growing, jittered) so racing saves spread out.
      if (attempt > 0) await new Promise((r) => setTimeout(r, Math.random() * 8 * attempt));
      const current = await readSoloCanvas(a.projectId);
      const merged = current ? Y.mergeUpdates([current.state, a.update]) : a.update;
      if (merged.byteLength > MAX_CANVAS_RAW_BYTES) throw tooBig();
      const { before, after } = layersBeforeAfter(current?.state ?? null, a.update);
      const { codec, bytes } = await packState(merged);
      if (bytes.byteLength > MAX_STORED_BYTES) throw tooBig();
      const fields = {
        codec,
        state: bytes,
        rawBytes: merged.byteLength,
        updatedBy: new Types.ObjectId(a.userId),
        updatedAt: new Date(),
        packedAt: null,
      };
      const write = async (session?: ClientSession): Promise<number | null> => {
        if (!current) {
          await CanvasDoc.create([{ _id: a.projectId, rev: 1, ...fields }], { session });
          return 1;
        }
        const res = await CanvasDoc.updateOne(
          { _id: a.projectId, rev: current.rev },
          { $set: { ...fields, rev: current.rev + 1 } },
          { session },
        );
        return res.matchedCount === 1 ? current.rev + 1 : null;
      };
      try {
        // Even drawing-only saves must serialize with permanent deletion. CAS still
        // rejects a stale snapshot; the next outer attempt reloads and validates it.
        const rev = await inTxn(async (session) => {
          if (after > before && after > LAYER_FLOOR) {
            const limit = await ownerLayerLimit(a.ownerId, session);
            if (after > limit) throw layerLimitError(limit, after);
          }
          const exists = await Project.updateOne(
            { _id: a.projectId, ownerId: a.ownerId, roomId: null, deletedAt: null },
            { $inc: { canvasWriteRevision: 1 } },
            { session, timestamps: false },
          );
          if (!exists.matchedCount) throw ApiError.notFound("Canvas not found");
          return write(session);
        });
        if (rev !== null) return rev;
      } catch (err) {
        if ((err as { code?: number }).code === 11000) continue; // another device saved first
        throw err;
      }
    }
    throw new ApiError(503, "BUSY", "The canvas is busy. Saving again shortly");
  });
}

/**
 * Appends a change to a room canvas (the caller has checked who may draw and authorship).
 * Every change is validated and counted in an owner-gated transaction, including drawing
 * and dependency resolution. Every retry reloads state; a rejection appends nothing.
 * The history budget is checked in the database before any history is unpacked or merged.
 * Past COMPACT_AT rows the append compacts afterwards (see `compactsAfterAppend`).
 * Returns the stored row's id and how full the history is with it (`historyUsed`; the merged
 * size counts the update unmerged, so it errs high).
 */
export async function appendRoomUpdate(a: {
  projectId: Types.ObjectId;
  roomId: Types.ObjectId;
  ownerId: Types.ObjectId;
  userId: string;
  update: Uint8Array;
  opIds: string[];
  epoch?: number;
}): Promise<{ id: string; historyUsed: number }> {
  const appended = await runCanvasWrite("gated", "appendRoomUpdate", async () => {
    const row = {
      projectId: a.projectId,
      roomId: a.roomId,
      by: new Types.ObjectId(a.userId),
      update: Buffer.from(a.update),
      opIds: a.opIds,
      epoch: a.epoch ?? 0,
    };
    return inTxn(async (session) => {
      const decision = await gateRoomCanvas(a.ownerId, a.projectId, a.roomId, session);
      const limit = decision.limits.layers,
        budget = roomAppendBudget(decision.pro);
      if (decision.canvasEpoch !== (a.epoch ?? 0)) throw epochMismatch();
      const size = await roomHistorySize(a.projectId, session, decision.canvasEpoch);
      const after = { rows: size.rows + 1, bytes: size.bytes + a.update.byteLength };
      assertHistoryWithinBudget(after, budget);
      const rows = await roomRows(a.projectId, session, decision.canvasEpoch);
      const state = rows.length ? await mergeRows(rows) : null;
      if ((state?.byteLength ?? 0) + a.update.byteLength > budget.maxMergedBytes)
        throw historyTooLarge();
      const layers = layersBeforeAfter(state, a.update);
      if (layers.after > layers.before && layers.after > limit) {
        throw layerLimitError(limit, layers.after);
      }
      await Project.updateOne(
        { _id: a.projectId },
        { $inc: { canvasWriteRevision: 1 } },
        { session, timestamps: false },
      );
      const [doc] = await CanvasUpdate.create([row], { session });
      return {
        id: doc._id.toString(),
        rowsAfter: rows.length + 1,
        historyUsed: historyUsed(
          {
            ...after,
            mergedBytes: (state?.byteLength ?? 0) + a.update.byteLength,
          },
          budget,
        ),
      };
    });
  });
  // Outside the append transaction: the stroke is already stored, and compaction takes the
  // same owner gate in its own transaction. Best effort; a failure leaves history as it was.
  if (compactsAfterAppend(appended.rowsAfter)) {
    await compactRoomCanvas(a.projectId).catch((err) =>
      console.error("[sync] compaction skipped", err instanceof Error ? err.name : err),
    );
  }
  return { id: appended.id, historyUsed: appended.historyUsed };
}

const prepared = new WeakSet<object>();

/** A canvas's artwork read for a duplicate; `layers` is checked before it is written. */
export type CanvasCopy = {
  readonly layers: number;
  readonly codec: StoredCodec;
  readonly bytes: Buffer;
  readonly rawBytes: number;
};

/** Reads a canvas for a duplicate; null only when empty. Oversize/recovery failures reject. */
export async function prepareCanvasCopy(from: {
  _id: unknown;
  roomId?: unknown;
}): Promise<CanvasCopy | null> {
  const state = await canvasState(from);
  if (Y.decodeUpdate(state).structs.length === 0) return null;
  const { codec, bytes } = await packState(state);
  if (bytes.byteLength > MAX_STORED_BYTES) throw tooBig();
  const copy: CanvasCopy = Object.freeze({
    layers: layersOf(state),
    codec,
    bytes,
    rawBytes: state.byteLength,
  });
  prepared.add(copy);
  return copy;
}

/**
 * Stores a prepared copy as a new solo canvas `to`. The duplicate checks `copy.layers`
 * against the new owner's limit in its transaction (lib/projects/service.ts, with
 * `assertCopyAllowed`) before calling this; the bytes written are the ones counted.
 */
export async function writeCanvasCopy(
  copy: CanvasCopy,
  to: Types.ObjectId,
  session?: ClientSession,
): Promise<boolean> {
  if (!prepared.has(copy)) throw new Error("writeCanvasCopy: not a prepared copy");
  return runCanvasWrite("gated", "writeCanvasCopy", async () => {
    await CanvasDoc.create(
      [
        {
          _id: to,
          codec: copy.codec,
          state: copy.bytes,
          rawBytes: copy.rawBytes,
          rev: 1,
        },
      ],
      { session },
    );
    return true;
  });
}

/** The duplicate's layer check: the new owner's limit, inside the duplicate transaction. */
export function assertCopyAllowed(
  copy: CanvasCopy,
  ownerId: Types.ObjectId,
  session: ClientSession,
): Promise<void> {
  return assertLayersAllowed(ownerId, copy.layers, session);
}

/* ------------------------------------------------------------- fixed writes */

/** Manual room-only checkpoint. All original rows remain immutable recovery data.
 * The gate serializes appends, rewrites and this generation switch across instances.
 * A preview is optimistic: commit refuses if any append changed the source revision.
 * Disabled until operators complete the homogeneous-server rollout checklist.
 */
export async function checkpointRoomCanvas(a: {
  projectId: Types.ObjectId;
  ownerId: Types.ObjectId;
  epoch: number;
  revision?: number;
  requestId?: string;
}): Promise<{
  epoch: number;
  committed: boolean;
  revision?: number;
  bytesBefore?: number;
  bytesAfter?: number;
  layers?: number;
  removedLayers?: number;
  removedBlobs?: number;
}> {
  if (process.env.CANVAS_CHECKPOINT_ENABLED !== "true") {
    throw new ApiError(503, "CHECKPOINT_UNAVAILABLE", "Manual checkpoints are not enabled yet.");
  }
  return runCanvasWrite("non-increasing", "checkpointRoomCanvas", () =>
    inTxn(async (session) => {
      const decision = await gateOwner(a.ownerId, session);
      if (!decision) throw ApiError.notFound("Owner not found");
      const project = await Project.findOne({
        _id: a.projectId,
        ownerId: a.ownerId,
        deletedAt: null,
      })
        .session(session)
        .lean();
      if (!project?.roomId) throw ApiError.notFound("Room canvas not found");
      const epoch = project.canvasEpoch ?? 0;
      if (a.requestId && project.checkpointRequestId === a.requestId && epoch === a.epoch + 1) {
        return { epoch, committed: true as const };
      }
      if (epoch !== a.epoch) throw epochMismatch();
      const revision = project.canvasWriteRevision ?? 0;
      if (a.requestId && a.revision !== revision)
        throw ApiError.conflict(
          "This canvas changed after preview. Preview the latest artwork before confirming.",
        );
      const size = await roomHistorySize(a.projectId, session, epoch);
      if (size.bytes > ROOM_REWRITE_CEILING.maxStoredBytes) throw historyTooLarge();
      const rows = await roomRows(a.projectId, session, epoch);
      const state = await mergeRows(rows);
      if (!rows.length || state.byteLength > ROOM_REWRITE_CEILING.maxMergedBytes)
        throw historyTooLarge();
      let checkpoint;
      try {
        checkpoint = await prepareEpochCheckpoint(state);
      } catch {
        throw recoveryRequired();
      }
      const packed = await packState(checkpoint.update);
      // A checkpoint may reduce an over-budget canvas but must never inflate stored data.
      if (packed.bytes.byteLength > size.bytes || packed.bytes.byteLength > MAX_STORED_BYTES)
        throw historyTooLarge();
      if (!a.requestId)
        return {
          epoch,
          revision,
          committed: false as const,
          bytesBefore: size.bytes,
          bytesAfter: packed.bytes.byteLength,
          layers: checkpoint.layers,
          removedLayers: checkpoint.removedLayers,
          removedBlobs: checkpoint.removedBlobs,
        };
      await CanvasUpdate.create(
        [
          {
            projectId: a.projectId,
            roomId: project.roomId,
            epoch: epoch + 1,
            by: a.ownerId,
            update: packed.bytes,
            codec: packed.codec,
            opIds: [...new Set(rows.flatMap((row) => row.opIds ?? []))],
            compacted: true,
          },
        ],
        { session },
      );
      await Project.updateOne(
        { _id: a.projectId },
        {
          $set: { canvasEpoch: epoch + 1, checkpointRequestId: a.requestId, archivedAt: null },
          $inc: { canvasWriteRevision: 1 },
        },
        { session, timestamps: false },
      );
      // No delete/update of old rows, even when the new generation is empty.
      return { epoch: epoch + 1, committed: true as const };
    }),
  );
}

/** Read-only recovery export: never uses the compaction-on-read path. Owner check is in the route. */
export async function readRoomRecovery(projectId: Types.ObjectId, epoch: number) {
  const current = await activeEpoch(projectId);
  if (epoch < 0 || epoch >= current) throw ApiError.notFound("Recovery generation not found");
  const rows = await roomRows(projectId, undefined, epoch);
  // Return original stored rows, not a rewritten Yjs update. Unknown content stays byte-exact.
  return rows.map((row) => ({
    id: String(row._id),
    codec: row.codec ?? "raw",
    bytes: Buffer.from(bytesOf(row.update)).toString("base64"),
    opIds: row.opIds ?? [],
  }));
}

export type RoomCanvasSeed = {
  projectId: Types.ObjectId;
  roomId: Types.ObjectId;
  /** Who the first state is stored as (the canvas owner). */
  by: Types.ObjectId;
  width: number;
  height: number;
  backgroundColor: string;
  createdAt: Date;
};

/**
 * Stores room canvases' first state, made here on the server (`initialCanvasUpdate`: canvas
 * settings and exactly one layer), in the caller's transaction.
 */
export async function seedRoomCanvases(seeds: RoomCanvasSeed[], session: ClientSession) {
  if (seeds.length === 0) return;
  await runCanvasWrite("fixed", "seedRoomCanvases", () =>
    CanvasUpdate.create(
      seeds.map((s) => ({
        projectId: s.projectId,
        roomId: s.roomId,
        by: s.by,
        update: Buffer.from(
          initialCanvasUpdate({
            width: s.width,
            height: s.height,
            backgroundColor: s.backgroundColor,
            ownerId: s.by.toString(),
          }),
        ),
        compacted: true, // everyone reads it on load; never broadcast
        createdAt: s.createdAt,
      })),
      { session, ordered: true },
    ),
  );
}

/* ---------------------------------------------------- non-increasing writes */

/**
 * Replaces many small updates with their merge in one transaction. Re-read under the same
 * gate as appends; don't rewrite malformed state. Only consumed row IDs are deleted.
 */
async function compactRoomCanvas(projectId: Types.ObjectId) {
  await runCanvasWrite("non-increasing", "compactRoomCanvas", () =>
    roomRewrite(projectId, async (rows, merged, session, roomId) => {
      if (rows.length <= COMPACT_AT || merged.byteLength > COMPACT_MAX_BYTES) return;
      // Inputs may already be compressed. A raw merged row can inflate stored history
      // past the append budget just by reading it. Keep the smaller lossless encoding,
      // and never grow stored bytes to reduce row count. This does not collect history.
      const packed = await packState(merged);
      const compressed = packed.bytes.byteLength < merged.byteLength;
      const update = compressed ? packed.bytes : Buffer.from(merged);
      const bytesBefore = rows.reduce((sum, row) => sum + bytesOf(row.update).byteLength, 0);
      if (update.byteLength > bytesBefore) return;
      const opIds = [...new Set(rows.flatMap((r) => r.opIds ?? []))];
      await CanvasUpdate.create(
        [
          {
            projectId,
            epoch: rows[0]?.epoch ?? 0,
            roomId,
            by: null,
            update,
            ...(compressed ? { codec: packed.codec } : {}),
            opIds,
            compacted: true,
          },
        ],
        { session },
      );
      await CanvasUpdate.deleteMany({ _id: trusted({ $in: rows.map((r) => r._id) }) }, { session });
    }),
  );
}

/**
 * The same canvas without the content of deleted items (undone and erased strokes keep only
 * their ids), as a client's own document holds it (gc). Returns `update` itself when that
 * isn't smaller, when some part waits on another, or when history cannot be classified.
 * The conservative history policy currently retains even known-looking tombstones: this
 * helper must not infer historical safety from the visible document or remove those bytes.
 */
export function withoutDeletedContent(update: Uint8Array): Uint8Array {
  // Live validity does not classify retained historical values. Never GC uncertain bytes,
  // even when this helper is used independently of the archive/repack admission checks.
  if (inspectDocumentState(update).emptyCleanup === "preserve") return update;
  const doc = new Y.Doc({ gc: true });
  try {
    Y.applyUpdate(doc, update);
    if (doc.store.pendingStructs || doc.store.pendingDs) return update;
    const out = Y.encodeStateAsUpdate(doc);
    return out.byteLength < update.byteLength ? out : update;
  } finally {
    doc.destroy();
  }
}

export type PackResult = { rows: number; bytesBefore: number; bytesAfter: number };

/**
 * Packs a quiet room canvas into cold storage: all its rows become one, merged, without
 * deleted content, compressed. Opening it later unpacks it (a few ms), and new strokes are
 * added as usual. Every op id is kept (restores still pass the author check). Same safety as
 * compaction: source validation and replacement are in an owner-gated transaction, and only
 * consumed rows are deleted by ID. Null when there's nothing to gain.
 */
export async function archiveRoomCanvas(projectId: Types.ObjectId): Promise<PackResult | null> {
  return runCanvasWrite("non-increasing", "archiveRoomCanvas", () =>
    roomRewrite(projectId, async (rows, whole, session, roomId) => {
      if (rows.length === 0) return null;
      if (rows.length === 1 && rows[0].codec) return null;
      const bytesBefore = rows.reduce((n, r) => n + bytesOf(r.update).byteLength, 0);
      const merged = withoutDeletedContent(whole);
      validateStoredState(merged);
      assertNoNewLayers(whole, merged, "archiveRoomCanvas");
      const { codec, bytes } = await packState(merged);
      if (bytes.byteLength > COMPACT_MAX_BYTES || bytes.byteLength >= bytesBefore) return null;
      await CanvasUpdate.create(
        [
          {
            projectId,
            epoch: rows[0]?.epoch ?? 0,
            roomId,
            by: null,
            update: bytes,
            codec,
            opIds: [...new Set(rows.flatMap((r) => r.opIds ?? []))],
            compacted: true, // never broadcast (lib/sync/hub.ts)
          },
        ],
        { session },
      );
      await CanvasUpdate.deleteMany({ _id: trusted({ $in: rows.map((r) => r._id) }) }, { session });
      return { rows: rows.length, bytesBefore, bytesAfter: bytes.byteLength };
    }),
  );
}

/**
 * Rewrites a quiet solo canvas without deleted content. Compare-and-swap on `rev` like a
 * save (a save meanwhile wins; the next run tries again); `updatedAt` stays, since nobody
 * edited it. Marks it packed either way, so it isn't read again until the next save.
 */
export async function repackSoloCanvas(
  projectId: Types.ObjectId,
  now = new Date(),
): Promise<PackResult | null> {
  return runCanvasWrite("non-increasing", "repackSoloCanvas", async () => {
    const row = await CanvasDoc.findById(projectId)
      .select({ codec: 1, state: 1, rev: 1 })
      .lean<StoredCanvas>();
    if (!row) return null;
    const bytesBefore = bytesOf(row.state).byteLength;
    let state: Uint8Array;
    try {
      state = await unpackState(row.codec, bytesOf(row.state));
    } catch {
      throw recoveryRequired();
    }
    validateStoredState(state);
    if (inspectDocumentState(state).emptyCleanup === "preserve") return null;
    const lean = withoutDeletedContent(state);
    validateStoredState(lean);
    if (lean === state) {
      await CanvasDoc.updateOne({ _id: projectId, rev: row.rev }, { $set: { packedAt: now } });
      return null;
    }
    assertNoNewLayers(state, lean, "repackSoloCanvas");
    const { codec, bytes } = await packState(lean);
    const res = await CanvasDoc.updateOne(
      { _id: projectId, rev: row.rev },
      {
        $set: { codec, state: bytes, rawBytes: lean.byteLength, packedAt: now },
        $inc: { rev: 1 },
      },
    );
    if (res.matchedCount !== 1) return null;
    return { rows: 1, bytesBefore, bytesAfter: bytes.byteLength };
  });
}

/* -------------------------------------------------- metadata and deletes */

/** Removes a person's id from the room canvas rows they wrote (account deletion). */
export async function clearCanvasAuthor(userId: Types.ObjectId): Promise<void> {
  await runCanvasWrite("metadata", "clearCanvasAuthor", () =>
    CanvasUpdate.updateMany({ by: userId }, { $set: { by: null } }),
  );
}

/** Deletes a canvas's stored state: its room rows and its solo document. */
export async function deleteCanvasState(projectId: Types.ObjectId): Promise<void> {
  await runCanvasWrite("delete", "deleteCanvasState", () =>
    Promise.all([CanvasUpdate.deleteMany({ projectId }), CanvasDoc.deleteOne({ _id: projectId })]),
  );
}
