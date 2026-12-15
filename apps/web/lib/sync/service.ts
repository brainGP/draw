import "server-only";
import { trusted, Types } from "mongoose";
import * as Y from "yjs";
import { ApiError } from "@/lib/api/errors";
import { loadProjectAccess } from "@/lib/projects/service";
import { keepRoomOpen, loadRoomFresh, scheduleOf } from "@/lib/rooms/service";
import { mayDrawOnRelayCanvas } from "@/lib/rooms/schedule";
import { isGameMode } from "@/lib/rooms/constants";
import { mayDrawInGame } from "@/lib/games/game";
import { gameCtxOf, gameStateOf } from "@/lib/games/stored";
import { CanvasDoc } from "@/models/CanvasDoc";
import { CanvasUpdate } from "@/models/CanvasUpdate";
import { Project } from "@/models/Project";
import { MAX_CANVAS_RAW_BYTES, packState, unpackState, type StoredCodec } from "./codec";
import { inspectUpdate } from "./inspect";

/** One update (a batch of strokes) may be at most this big. */
export const MAX_UPDATE_BYTES = 1_000_000;
/**
 * A solo canvas save may be bigger: the first save of a canvas drawn before server saves
 * existed carries the whole canvas. Limits are for the bytes as sent (gzipped, under the
 * 4.5 MB request limit of Vercel Functions) and once unzipped.
 */
export const MAX_SOLO_SAVE_WIRE_BYTES = 4_000_000;
export const MAX_SOLO_SAVE_RAW_BYTES = 32 * 1024 * 1024;
/** A stored canvas must fit in one MongoDB document (16 MB) with room to spare. */
const MAX_STORED_BYTES = 15_000_000;
/** Above this many stored updates, reading a canvas merges them into one. */
export const COMPACT_AT = 200;
/** A merged canvas larger than this stays in pieces (a document is at most 16 MB). */
const COMPACT_MAX_BYTES = 12_000_000;

type LeanUpdate = {
  _id: Types.ObjectId;
  update: { buffer: ArrayBufferLike } | Uint8Array;
  opIds?: string[];
  /** A packed (cold) row: `update` is compressed (see `archiveRoomCanvas`). */
  codec?: StoredCodec;
};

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

type StoredCanvas = { codec: StoredCodec; state: LeanUpdate["update"]; rev: number };

/** A solo canvas's server copy (raw Yjs update) and its revision, or null before its first save. */
async function loadSolo(projectId: Types.ObjectId) {
  const row = await CanvasDoc.findById(projectId)
    .select({ codec: 1, state: 1, rev: 1 })
    .lean<StoredCanvas>();
  if (!row) return null;
  return { rev: row.rev, state: await unpackState(row.codec, bytesOf(row.state)) };
}

/** A room canvas's stored updates, merged (and compacted once there are many). */
async function loadRoomState(project: { _id: unknown; roomId?: unknown }) {
  const rows = await CanvasUpdate.find({ projectId: project._id as Types.ObjectId })
    .sort({ _id: 1 })
    .select({ update: 1, opIds: 1, codec: 1 })
    .lean<LeanUpdate[]>();
  const parts = await Promise.all(rows.map(rowUpdate));
  const merged = parts.length === 1 ? parts[0] : Y.mergeUpdates(parts);
  if (rows.length > COMPACT_AT) {
    await compact(
      project._id as Types.ObjectId,
      project.roomId as Types.ObjectId,
      rows,
      merged,
    ).catch((err) =>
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
  if (project.roomId) return loadRoomState(project);
  return (await loadSolo(project._id as Types.ObjectId))?.state ?? Y.mergeUpdates([]);
}

/**
 * What the server has that a copy with state vector `sv` lacks, plus the server's own state
 * vector (so the client can send back what the server lacks).
 */
export async function readCanvas(
  userId: string,
  projectId: string,
  sv: Uint8Array | null,
): Promise<{ update: Uint8Array; stateVector: Uint8Array }> {
  const { project } = await loadProjectAccess(userId, projectId, "view");
  const merged = await canvasState(project);
  let update: Uint8Array;
  try {
    update = sv && sv.byteLength > 0 ? Y.diffUpdate(merged, sv) : merged;
  } catch {
    throw ApiError.badRequest("Not a state vector");
  }
  return { update, stateVector: Y.encodeStateVectorFromUpdate(merged) };
}

/**
 * Replaces many small updates with their merge. The merged row is inserted before the
 * originals are deleted (by id, so updates that arrived meanwhile are untouched); a crash in
 * between only leaves duplicates, which Yjs ignores.
 */
async function compact(
  projectId: Types.ObjectId,
  roomId: Types.ObjectId,
  rows: LeanUpdate[],
  merged: Uint8Array,
) {
  if (merged.byteLength > COMPACT_MAX_BYTES) return;
  const opIds = [...new Set(rows.flatMap((r) => r.opIds ?? []))];
  await CanvasUpdate.create({
    projectId,
    roomId,
    by: null,
    update: Buffer.from(merged),
    opIds,
    compacted: true,
  });
  await CanvasUpdate.deleteMany({ _id: trusted({ $in: rows.map((r) => r._id) }) });
}

/**
 * Saves a change to a solo canvas: merges it into the stored canvas and stores the result,
 * compressed. Compare-and-swap on `rev`: if another device saved in between, merge again.
 *
 * Unlike rooms (open to anyone with the code), a solo canvas is only changed by its owner and
 * the editors they chose, so authorship of strokes isn't checked here: undo can bring back
 * someone else's stroke, and a solo canvas keeps no history of removed strokes to tell that
 * apart from a forgery. Authors are display data only on solo canvases.
 */
async function saveSolo(userId: string, projectId: Types.ObjectId, update: Uint8Array) {
  inspectUpdate(update); // 400 unless it's a Yjs update
  for (let attempt = 0; attempt < 10; attempt++) {
    // Lost a race: wait a little (growing, jittered) so racing saves spread out.
    if (attempt > 0) await new Promise((r) => setTimeout(r, Math.random() * 8 * attempt));
    const current = await loadSolo(projectId);
    const merged = current ? Y.mergeUpdates([current.state, update]) : update;
    if (merged.byteLength > MAX_CANVAS_RAW_BYTES) throw tooBig();
    const { codec, bytes } = await packState(merged);
    if (bytes.byteLength > MAX_STORED_BYTES) throw tooBig();
    const fields = {
      codec,
      state: bytes,
      rawBytes: merged.byteLength,
      updatedBy: new Types.ObjectId(userId),
      updatedAt: new Date(),
      packedAt: null,
    };
    if (!current) {
      try {
        await CanvasDoc.create({ _id: projectId, rev: 1, ...fields });
        return 1;
      } catch (err) {
        if ((err as { code?: number }).code === 11000) continue; // another device saved first
        throw err;
      }
    }
    const res = await CanvasDoc.updateOne(
      { _id: projectId, rev: current.rev },
      { $set: { ...fields, rev: current.rev + 1 } },
    );
    if (res.matchedCount === 1) return current.rev + 1;
  }
  throw new ApiError(503, "BUSY", "The canvas is busy. Saving again shortly");
}

function tooBig() {
  return new ApiError(413, "PAYLOAD_TOO_LARGE", "This canvas is too big to save online");
}

/**
 * Stores a change to a canvas: solo canvases go to `saveSolo`; for a room canvas, checks that they may change it
 * now (role, and for a running relay, whose turn it is) and that every op it adds is theirs,
 * or one that was on this canvas before (an undo bringing back a removed stroke).
 */
export async function appendUpdate(
  userId: string,
  projectId: string,
  update: Uint8Array,
): Promise<{ id: string }> {
  if (update.byteLength === 0) throw ApiError.badRequest("Empty update");
  const { project } = await loadProjectAccess(userId, projectId, "edit");
  if (!project.roomId) {
    const rev = await saveSolo(userId, project._id as Types.ObjectId, update);
    await touchProject(project._id as Types.ObjectId, userId);
    return { id: `rev-${rev}` };
  }
  if (update.byteLength > MAX_UPDATE_BYTES) {
    throw new ApiError(413, "PAYLOAD_TOO_LARGE", "This change is too large to share");
  }
  const roomId = project.roomId as Types.ObjectId;
  const room = await loadRoomFresh(roomId);
  if (room?.mode === "relay" && room.status !== "ended") {
    if (!mayDrawOnRelayCanvas(scheduleOf(room), userId, project._id.toString(), Date.now())) {
      throw new ApiError(403, "NOT_YOUR_TURN", "It's not your turn on this canvas");
    }
  }
  if (room && isGameMode(room.mode) && room.status !== "ended") {
    const ctx = gameCtxOf(room);
    const state = gameStateOf(room);
    if (
      !ctx ||
      !state ||
      room.status !== "live" ||
      !mayDrawInGame(state, ctx, userId, project._id.toString(), Date.now())
    ) {
      throw new ApiError(403, "NOT_YOUR_TURN", "You can't draw on this canvas right now");
    }
  }

  const facts = inspectUpdate(update);
  if (facts.layerAuthors.some((a) => a !== userId)) {
    throw ApiError.forbidden("Layers can only be added in your own name");
  }
  const foreign = [...new Set(facts.ops.filter((o) => o.by !== userId).map((o) => o.id))];
  if (foreign.length > 0) {
    const known = new Set(
      (await CanvasUpdate.distinct("opIds", {
        projectId: project._id,
        opIds: trusted({ $in: foreign }),
      })) as string[],
    );
    if (foreign.some((id) => !known.has(id))) {
      throw ApiError.forbidden("Strokes can only be added in your own name");
    }
  }

  const doc = await CanvasUpdate.create({
    projectId: project._id,
    roomId,
    by: new Types.ObjectId(userId),
    update: Buffer.from(update),
    opIds: facts.ops.map((o) => o.id),
  });
  await touchProject(project._id as Types.ObjectId, userId);
  if (project.archivedAt) {
    // Edited after it was packed: the daily job may pack it again once it is quiet.
    await Project.updateOne({ _id: project._id }, { $set: { archivedAt: null } }).catch(() => {});
  }
  if (room) await keepRoomOpen(room);
  return { id: doc._id.toString() };
}

/** "Last modified" on the canvases page, at most twice a minute per canvas. */
async function touchProject(projectId: Types.ObjectId, userId: string) {
  await Project.updateOne(
    { _id: projectId, updatedAt: trusted({ $lt: new Date(Date.now() - 30_000) }) },
    { $set: { lastEditedBy: new Types.ObjectId(userId) } },
  ).catch(() => {});
}

/** Gives a new canvas (a duplicate) a copy of another canvas's artwork. */
export async function copyCanvas(from: { _id: unknown; roomId?: unknown }, to: Types.ObjectId) {
  const state = await canvasState(from);
  if (Y.decodeUpdate(state).structs.length === 0) return false;
  const { codec, bytes } = await packState(state);
  if (bytes.byteLength > MAX_STORED_BYTES) return false;
  await CanvasDoc.create({ _id: to, codec, state: bytes, rawBytes: state.byteLength, rev: 1 });
  return true;
}

/* ------------------------------------------------------------ cold storage */

/**
 * The same canvas without the content of deleted items (undone and erased strokes keep only
 * their ids), as a client's own document holds it (gc). Returns `update` itself when that
 * isn't smaller, or when some part of it waits on another (never drops what can't be placed).
 */
export function withoutDeletedContent(update: Uint8Array): Uint8Array {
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

/** Whether anyone ever drew on this room canvas (a stroke, a fill: any op), even if erased since. */
export async function roomCanvasHasDrawing(projectId: Types.ObjectId): Promise<boolean> {
  return !!(await CanvasUpdate.exists({ projectId, opIds: trusted({ $type: "string" }) }));
}

export type PackResult = { rows: number; bytesBefore: number; bytesAfter: number };

/**
 * Packs a quiet room canvas into cold storage: all its rows become one, merged, without
 * deleted content, compressed. Opening it later unpacks it (`loadRoomState`, a few ms), and
 * new strokes are added as usual. Every op id is kept (restores still pass the author check).
 * Same safety as `compact`: the packed row is written first and only the rows read are
 * deleted, by id, so strokes that arrive meanwhile stay. Null when there's nothing to gain.
 */
export async function archiveRoomCanvas(projectId: Types.ObjectId): Promise<PackResult | null> {
  const rows = await CanvasUpdate.find({ projectId })
    .sort({ _id: 1 })
    .select({ update: 1, opIds: 1, codec: 1, roomId: 1 })
    .lean<(LeanUpdate & { roomId: Types.ObjectId | null })[]>();
  if (rows.length === 0) return null;
  if (rows.length === 1 && rows[0].codec) return null; // already packed
  const bytesBefore = rows.reduce((n, r) => n + bytesOf(r.update).byteLength, 0);
  const parts = await Promise.all(rows.map(rowUpdate));
  const merged = withoutDeletedContent(parts.length === 1 ? parts[0] : Y.mergeUpdates(parts));
  const { codec, bytes } = await packState(merged);
  if (bytes.byteLength > COMPACT_MAX_BYTES || bytes.byteLength >= bytesBefore) return null;
  await CanvasUpdate.create({
    projectId,
    roomId: rows[rows.length - 1].roomId,
    by: null,
    update: bytes,
    codec,
    opIds: [...new Set(rows.flatMap((r) => r.opIds ?? []))],
    compacted: true, // never broadcast (lib/sync/hub.ts)
  });
  await CanvasUpdate.deleteMany({ _id: trusted({ $in: rows.map((r) => r._id) }) });
  return { rows: rows.length, bytesBefore, bytesAfter: bytes.byteLength };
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
  const row = await CanvasDoc.findById(projectId)
    .select({ codec: 1, state: 1, rev: 1 })
    .lean<StoredCanvas>();
  if (!row) return null;
  const bytesBefore = bytesOf(row.state).byteLength;
  const state = await unpackState(row.codec, bytesOf(row.state));
  const lean = withoutDeletedContent(state);
  if (lean === state) {
    await CanvasDoc.updateOne({ _id: projectId, rev: row.rev }, { $set: { packedAt: now } });
    return null;
  }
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
}
