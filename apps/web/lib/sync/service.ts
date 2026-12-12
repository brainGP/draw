import "server-only";
import { trusted, Types } from "mongoose";
import * as Y from "yjs";
import { ApiError } from "@/lib/api/errors";
import { loadProjectAccess } from "@/lib/projects/service";
import { loadRoomFresh, scheduleOf } from "@/lib/rooms/service";
import { mayDrawOnRelayCanvas } from "@/lib/rooms/schedule";
import { CanvasUpdate } from "@/models/CanvasUpdate";
import { Project } from "@/models/Project";
import { inspectUpdate } from "./inspect";

/** One update (a batch of strokes) may be at most this big. */
export const MAX_UPDATE_BYTES = 1_000_000;
/** Above this many stored updates, reading a canvas merges them into one. */
export const COMPACT_AT = 200;
/** A merged canvas larger than this stays in pieces (a document is at most 16 MB). */
const COMPACT_MAX_BYTES = 12_000_000;

type LeanUpdate = {
  _id: Types.ObjectId;
  update: { buffer: ArrayBufferLike } | Uint8Array;
  opIds?: string[];
};

function bytesOf(u: LeanUpdate["update"]): Uint8Array {
  if (u instanceof Uint8Array) return u;
  // A BSON Binary from .lean(): the bytes are `buffer` up to `position`.
  const bin = u as { buffer: Uint8Array | ArrayBufferLike; position?: number };
  const b = bin.buffer instanceof Uint8Array ? bin.buffer : new Uint8Array(bin.buffer);
  return typeof bin.position === "number" ? b.subarray(0, bin.position) : b;
}

async function roomCanvas(userId: string, projectId: string, action: "view" | "edit") {
  const { project, role } = await loadProjectAccess(userId, projectId, action);
  if (!project.roomId) {
    // Solo canvases are kept on the device only; nothing to sync.
    throw ApiError.conflict("This canvas isn't part of a draw-together room");
  }
  return { project, role, roomId: project.roomId as Types.ObjectId };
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
  const { project } = await roomCanvas(userId, projectId, "view");
  const rows = await CanvasUpdate.find({ projectId: project._id })
    .sort({ _id: 1 })
    .select({ update: 1, opIds: 1 })
    .lean<LeanUpdate[]>();
  const parts = rows.map((r) => bytesOf(r.update));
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
 * Stores a participant's change to a room canvas, after checking that they may change it
 * now (role, and for a running relay, whose turn it is) and that every op it adds is theirs,
 * or one that was on this canvas before (an undo bringing back a removed stroke).
 */
export async function appendUpdate(
  userId: string,
  projectId: string,
  update: Uint8Array,
): Promise<{ id: string }> {
  if (update.byteLength === 0) throw ApiError.badRequest("Empty update");
  if (update.byteLength > MAX_UPDATE_BYTES) {
    throw new ApiError(413, "PAYLOAD_TOO_LARGE", "This change is too large to share");
  }
  const { project, roomId } = await roomCanvas(userId, projectId, "edit");
  const room = await loadRoomFresh(roomId);
  if (room?.mode === "relay" && room.status !== "ended") {
    if (!mayDrawOnRelayCanvas(scheduleOf(room), userId, project._id.toString(), Date.now())) {
      throw new ApiError(403, "NOT_YOUR_TURN", "It's not your turn on this canvas");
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
  // "Last modified" in the lobby, at most twice a minute per canvas.
  await Project.updateOne(
    { _id: project._id, updatedAt: trusted({ $lt: new Date(Date.now() - 30_000) }) },
    { $set: { lastEditedBy: new Types.ObjectId(userId) } },
  ).catch(() => {});
  return { id: doc._id.toString() };
}
