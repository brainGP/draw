import "server-only";
import { Types } from "mongoose";
import { z } from "zod";
import { ApiError } from "@/lib/api/errors";
import { RoomLive } from "@/models/RoomLive";
import { mayDrawInGame } from "@/lib/games/game";
import { gameCtxOf, gameStateOf } from "@/lib/games/stored";
import { isGameMode } from "./constants";
import { mayDrawOnRelayCanvas } from "./schedule";
import { getRoomForParticipant, scheduleOf } from "./service";

/** A slice of a stroke in progress: canvas px and pressure, x, y, p, x, y, p… */
export const LiveSliceInput = z
  .object({
    projectId: z.string().regex(/^[a-f0-9]{24}$/i),
    strokeId: z.string().min(1).max(40),
    seq: z.number().int().min(0).max(100_000),
    pts: z.array(z.number().finite()).max(3 * 600),
    style: z
      .object({
        color: z.number().int().min(0).max(0xffffff),
        size: z.number().min(0.5).max(1000),
        opacity: z.number().min(0).max(1),
        erase: z.boolean(),
      })
      .strict(),
    done: z.boolean(),
  })
  .strict()
  .refine((v) => v.pts.length % 3 === 0, { message: "Points come in threes", path: ["pts"] });
export type LiveSliceInput = z.infer<typeof LiveSliceInput>;

/**
 * Relays a slice of a stroke in progress to the room. Only to a canvas of this room that the
 * sender may draw on now; it is never stored beyond a short TTL (the finished stroke arrives
 * as a canvas update).
 */
export async function postLiveSlice(userId: string, roomId: string, slice: LiveSliceInput) {
  const room = await getRoomForParticipant(userId, roomId);
  if (room.status === "lobby") throw ApiError.conflict("The room hasn't started");
  if (isGameMode(room.mode)) {
    const ctx = gameCtxOf(room);
    const state = gameStateOf(room);
    const ok =
      !!ctx &&
      !!state &&
      room.status === "live" &&
      mayDrawInGame(state, ctx, userId, slice.projectId, Date.now());
    if (!ok) throw new ApiError(403, "NOT_YOUR_TURN", "You can't draw on this canvas now");
    return saveSlice(room._id, userId, slice);
  }
  const canvas = room.participants.find((p) => p.canvasId?.toString() === slice.projectId);
  if (!canvas) throw ApiError.notFound("Canvas not found");
  const allowed =
    room.mode === "shared"
      ? true
      : room.mode === "side-by-side"
        ? canvas.userId.toString() === userId
        : room.status === "ended"
          ? canvas.userId.toString() === userId
          : mayDrawOnRelayCanvas(scheduleOf(room), userId, slice.projectId, Date.now());
  if (!allowed) throw new ApiError(403, "NOT_YOUR_TURN", "You can't draw on this canvas now");
  await saveSlice(room._id, userId, slice);
}

async function saveSlice(roomId: Types.ObjectId, userId: string, slice: LiveSliceInput) {
  await RoomLive.create({
    roomId,
    projectId: new Types.ObjectId(slice.projectId),
    userId: new Types.ObjectId(userId),
    strokeId: slice.strokeId,
    seq: slice.seq,
    pts: slice.pts.map((v) => Math.round(v * 10) / 10),
    style: slice.style,
    done: slice.done,
  });
}
