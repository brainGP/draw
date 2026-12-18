import "server-only";
import { z } from "zod";
import { Types } from "mongoose";
import { assertCanvasEpoch } from "@/lib/sync/canvas-store";
import "@/lib/zod-browser";
import { ApiError } from "@/lib/api/errors";
import { roomBus, RealtimeUnavailable } from "@/lib/realtime/bus";
import { canSeeCanvas, mayDrawInGame } from "@/lib/games/game";
import { gameCtxOf, gameStateOf } from "@/lib/games/stored";
import { isGameMode } from "./constants";
import { mayDrawOnRelayCanvas } from "./schedule";
import { cacheableForLive, cachedLiveRoom, rememberLiveRoom } from "./live-room-cache";
import { getRoomForParticipant, scheduleOf, type LeanRoom } from "./service";

/** A slice of a stroke in progress: canvas px and pressure, x, y, p, x, y, p… */
export const LiveSliceInput = z
  .object({
    projectId: z.string().regex(/^[a-f0-9]{24}$/i),
    epoch: z.number().int().nonnegative().optional(),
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
  const room = await roomForLive(userId, roomId, slice.projectId);
  await assertCanvasEpoch(new Types.ObjectId(slice.projectId), slice.epoch ?? 0);
  await relaySlice(room._id.toString(), userId, slice);
}

/**
 * The room, once `userId` may send strokes in progress to `projectId` in it now (else the
 * refusal is thrown). A recent copy of the room (started shared / side-by-side rooms only)
 * may allow it; a refusal is never taken from a copy: the room is read again and checked.
 */
async function roomForLive(userId: string, roomId: string, projectId: string): Promise<LeanRoom> {
  const cached = cachedLiveRoom(userId, roomId);
  if (cached && mayPostLive(userId, cached, { projectId }) === null) return cached;
  const room = await getRoomForParticipant(userId, roomId);
  const refused = mayPostLive(userId, room, { projectId });
  if (refused) throw refused;
  rememberLiveRoom(userId, roomId, room);
  return room;
}

/**
 * How long a draw grant for the realtime service lasts. In started shared and side-by-side
 * rooms the right depends only on membership, which can't change once a room has started;
 * the grant still ends soon after "Play again" makes it a lobby. Relay turns and game phases
 * change with the clock, so their grants are short (relay already allows ROUND_GRACE_MS of
 * drawing past a turn) and the browser renews them while drawing.
 */
export const LIVE_GRANT_MS = 20_000;
export const LIVE_GRANT_TIMED_MS = 3_000;

/**
 * Who may see strokes in progress on `projectId`: the same rule as the room stream's
 * (`hidden` in app/api/rooms/[id]/stream): everyone in the room, except in games, where
 * only those who may see the canvas now. Ids, from the room as just read.
 */
export function liveAudience(room: LeanRoom, projectId: string): string[] {
  const ctx = gameCtxOf(room);
  const state = ctx ? gameStateOf(room) : null;
  return room.participants
    .map((p) => String(p.userId))
    .filter((u) => !ctx || !state || canSeeCanvas(state, ctx, u, projectId));
}

/**
 * Checks that `userId` may draw on `projectId` in the room now: the room id, grant life, and
 * the audience the realtime service may send the strokes to. The audience is at most a grant
 * old (20 s; 3 s in games): someone who came in since gets them through the room stream, and
 * someone removed since may still get previews until it ends (finished strokes stop at once).
 */
export async function liveGrantFor(userId: string, roomId: string, projectId: string) {
  const room = await roomForLive(userId, roomId, projectId);
  // Fly v1 cannot authenticate an epoch. New generations deliberately use HTTP/SSE.
  await assertCanvasEpoch(new Types.ObjectId(projectId), 0);
  return {
    roomId: room._id.toString(),
    ttlMs: cacheableForLive(room) ? LIVE_GRANT_MS : LIVE_GRANT_TIMED_MS,
    audience: liveAudience(room, projectId),
  };
}

/** Null when `userId` may send this slice in `room`, else the error to answer with. */
function mayPostLive(
  userId: string,
  room: LeanRoom,
  slice: { projectId: string },
): ApiError | null {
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
      ...(slice.epoch ? { epoch: slice.epoch } : {}),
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
