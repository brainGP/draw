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
import { Project } from "@/models/Project";
import {
  appendRoomUpdate,
  assertCanvasEpoch,
  canvasState,
  knownRoomOpIds,
  prepareCanvasCopy,
  roomHistoryUsed,
  saveSoloState,
  writeCanvasCopy,
} from "./canvas-store";
import { inspectUpdate } from "./inspect";

// Kept here for existing importers (maintenance, routes, tests); they live in the store.
export {
  archiveRoomCanvas,
  COMPACT_AT,
  repackSoloCanvas,
  roomCanvasHasDrawing,
  withoutDeletedContent,
  type PackResult,
} from "./canvas-store";

/** One update (a batch of strokes) may be at most this big. */
export const MAX_UPDATE_BYTES = 1_000_000;
/**
 * A solo canvas save may be bigger: the first save of a canvas drawn before server saves
 * existed carries the whole canvas. Limits are for the bytes as sent (gzipped, under the
 * 4.5 MB request limit of Vercel Functions) and once unzipped.
 */
export const MAX_SOLO_SAVE_WIRE_BYTES = 4_000_000;
export const MAX_SOLO_SAVE_RAW_BYTES = 32 * 1024 * 1024;

/**
 * What the server has that a copy with state vector `sv` lacks, plus the server's own state
 * vector (so the client can send back what the server lacks) and, for a room canvas, how full
 * its history is (`historyUsed` in canvas-store; null for solo canvases).
 */
export async function readCanvas(
  userId: string,
  projectId: string,
  sv: Uint8Array | null,
  epoch = 0,
): Promise<{
  update: Uint8Array;
  stateVector: Uint8Array;
  historyUsed: number | null;
  epoch: number;
}> {
  const { project } = await loadProjectAccess(userId, projectId, "view");
  await assertCanvasEpoch(project._id as Types.ObjectId, epoch);
  const merged = await canvasState(project);
  let update: Uint8Array;
  try {
    update = sv && sv.byteLength > 0 ? Y.diffUpdate(merged, sv) : merged;
  } catch {
    throw ApiError.badRequest("Not a state vector");
  }
  // After canvasState: reading may have just compacted the rows being sized.
  const historyUsed = project.roomId
    ? await roomHistoryUsed(project._id as Types.ObjectId, merged.byteLength)
    : null;
  await assertCanvasEpoch(project._id as Types.ObjectId, epoch);
  return { update, stateVector: Y.encodeStateVectorFromUpdate(merged), historyUsed, epoch };
}

/**
 * Stores a change to a canvas: solo canvases go to `saveSoloState`; for a room canvas, checks that they may change it
 * now (role, and for a running relay, whose turn it is) and that every op it adds is theirs,
 * or one that was on this canvas before (an undo bringing back a removed stroke). A room
 * canvas's answer also says how full its history now is (`historyUsed`).
 */
export async function appendUpdate(
  userId: string,
  projectId: string,
  update: Uint8Array,
  epoch = 0,
): Promise<{ id: string; historyUsed?: number }> {
  if (update.byteLength === 0) throw ApiError.badRequest("Empty update");
  const { project } = await loadProjectAccess(userId, projectId, "edit");
  await assertCanvasEpoch(project._id as Types.ObjectId, epoch);
  if (!project.roomId) {
    inspectUpdate(update); // 400 unless it's a Yjs update
    // Unlike rooms (open to anyone with the code), a solo canvas is only changed by its owner
    // and the editors they chose, so authorship of strokes isn't checked: undo can bring back
    // someone else's stroke, and a solo canvas keeps no history of removed strokes to tell
    // that apart from a forgery. Authors are display data only on solo canvases.
    const rev = await saveSoloState({
      projectId: project._id as Types.ObjectId,
      ownerId: project.ownerId as Types.ObjectId,
      userId,
      update,
    });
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
    const known = await knownRoomOpIds(project._id, foreign, epoch);
    if (foreign.some((id) => !known.has(id))) {
      throw ApiError.forbidden("Strokes can only be added in your own name");
    }
  }

  // Refused (403 LAYER_LIMIT) if it adds layers past the canvas owner's limit.
  const { id, historyUsed } = await appendRoomUpdate({
    projectId: project._id as Types.ObjectId,
    roomId,
    ownerId: project.ownerId as Types.ObjectId,
    userId,
    update,
    opIds: facts.ops.map((o) => o.id),
    epoch,
  });
  await touchProject(project._id as Types.ObjectId, userId);
  if (project.archivedAt) {
    // Edited after it was packed: the daily job may pack it again once it is quiet.
    await Project.updateOne({ _id: project._id }, { $set: { archivedAt: null } }).catch(() => {});
  }
  if (room) await keepRoomOpen(room);
  return { id, historyUsed };
}

/** "Last modified" on the canvases page, at most twice a minute per canvas. */
async function touchProject(projectId: Types.ObjectId, userId: string) {
  await Project.updateOne(
    { _id: projectId, updatedAt: trusted({ $lt: new Date(Date.now() - 30_000) }) },
    { $set: { lastEditedBy: new Types.ObjectId(userId) } },
  ).catch(() => {});
}

/**
 * Copies a canvas's artwork into a duplicate, in two steps (lib/projects/service.ts
 * `duplicateProject`): read and count it, check the layers in the duplicate transaction,
 * then write exactly what was counted.
 */
export const canvasCopier = { prepare: prepareCanvasCopy, write: writeCanvasCopy };
