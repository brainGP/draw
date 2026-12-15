import "server-only";
import { z } from "zod";
import "@/lib/zod-browser";
import { ApiError } from "@/lib/api/errors";
import { roomBus, RealtimeUnavailable } from "@/lib/realtime/bus";
import { mayDrawInGame } from "@/lib/games/game";
import { gameCtxOf, gameStateOf } from "@/lib/games/stored";
import { isGameMode } from "./constants";
import { mayDrawOnRelayCanvas } from "./schedule";
import { cachedLiveRoom, rememberLiveRoom } from "./live-room-cache";
import { getRoomForParticipant, scheduleOf, type LeanRoom } from "./service";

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
    /** The stroke was discarded (pinch, Escape, tool switch): drop its preview now. */
    cancel: z.literal(true).optional(),
  })
  .strict()
  .refine((v) => v.pts.length % 3 === 0, { message: "Points come in threes", path: ["pts"] });
export type LiveSliceInput = z.infer<typeof LiveSliceInput>;

/**
 * Relays a slice of a stroke in progress to the room. Only to a canvas of this room that the
 * sender may draw on now. It goes over Redis Pub/Sub and is never stored: the finished
 * stroke arrives as a canvas update, which is durable (MongoDB).
 */
export async function postLiveSlice(userId: string, roomId: string, slice: LiveSliceInput) {
  // A recent copy of the room (started shared / side-by-side rooms only) may allow the slice;
  // a refusal is never taken from a copy: the room is read again and checked again.
  const cached = cachedLiveRoom(userId, roomId);
  if (cached && mayPostLive(userId, cached, slice) === null)
    return relaySlice(cached._id.toString(), userId, slice);
  const room = await getRoomForParticipant(userId, roomId);
  const refused = mayPostLive(userId, room, slice);
  if (refused) throw refused;
  rememberLiveRoom(userId, roomId, room);
  await relaySlice(room._id.toString(), userId, slice);
}

/** Null when `userId` may send this slice in `room`, else the error to answer with. */
function mayPostLive(userId: string, room: LeanRoom, slice: LiveSliceInput): ApiError | null {
  if (room.status === "lobby") return ApiError.conflict("The room hasn't started");
  const notYourTurn = () => new ApiError(403, "NOT_YOUR_TURN", "You can't draw on this canvas now");
  if (isGameMode(room.mode)) {
    const ctx = gameCtxOf(room);
    const state = gameStateOf(room);
    const ok =
      !!ctx &&
      !!state &&
      room.status === "live" &&
      mayDrawInGame(state, ctx, userId, slice.projectId, Date.now());
    return ok ? null : notYourTurn();
  }
  const canvas = room.participants.find((p) => p.canvasId?.toString() === slice.projectId);
  if (!canvas) return ApiError.notFound("Canvas not found");
  const allowed =
    room.mode === "shared"
      ? true
      : room.mode === "side-by-side"
        ? canvas.userId.toString() === userId
        : room.status === "ended"
          ? canvas.userId.toString() === userId
          : mayDrawOnRelayCanvas(scheduleOf(room), userId, slice.projectId, Date.now());
  return allowed ? null : notYourTurn();
}

async function relaySlice(roomId: string, userId: string, slice: LiveSliceInput) {
  try {
    await roomBus().publish({
      type: "live",
      roomId,
      projectId: slice.projectId,
      userId,
      strokeId: slice.strokeId,
      seq: slice.seq,
      pts: slice.pts.map((v) => Math.round(v * 10) / 10),
      style: slice.style,
      done: slice.done,
      ...(slice.cancel ? { cancel: true as const } : {}),
    });
  } catch (err) {
    if (err instanceof RealtimeUnavailable)
      throw new ApiError(503, "REALTIME_UNAVAILABLE", "Live drawing is reconnecting");
    throw err;
  }
}
