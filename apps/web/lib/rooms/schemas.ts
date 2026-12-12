import { z } from "zod";
import { hexColor, objectIdString } from "@/lib/projects/schemas";
import {
  ROOM_MODES,
  ROOM_STATUSES,
  ROUND_MINUTES_MAX,
  ROUND_MINUTES_MIN,
  ROUND_SECONDS_MAX,
  ROUND_SECONDS_MIN,
  ROUNDS_MAX,
} from "./constants";

/** Room canvases stay moderate: everyone downloads every canvas in the room. */
export const ROOM_CANVAS_MIN = 256;
export const ROOM_CANVAS_MAX = 4096;

const roomSide = z
  .number({ error: "Must be a number" })
  .int("Must be a whole number of pixels")
  .min(ROOM_CANVAS_MIN, `At least ${ROOM_CANVAS_MIN} px`)
  .max(ROOM_CANVAS_MAX, `At most ${ROOM_CANVAS_MAX} px`);

export const roomName = z
  .string()
  .trim()
  .min(1, "Give the room a name")
  .max(60, "Room names are at most 60 characters");

const roundMinutes = z
  .number()
  .int()
  .min(ROUND_MINUTES_MIN, `At least ${ROUND_MINUTES_MIN} minute`)
  .max(ROUND_MINUTES_MAX, `At most ${ROUND_MINUTES_MAX} minutes`);

const roundSeconds = z
  .number()
  .int()
  .min(ROUND_SECONDS_MIN, `At least ${ROUND_SECONDS_MIN} seconds`)
  .max(ROUND_SECONDS_MAX, `At most ${ROUND_SECONDS_MAX / 60} minutes`);

const rounds = z.number().int().min(0).max(ROUNDS_MAX, `At most ${ROUNDS_MAX} rounds`);

export const CreateRoomInput = z
  .object({
    name: roomName.optional(),
    mode: z.enum(ROOM_MODES),
    roundMinutes: roundMinutes.optional(),
    roundSeconds: roundSeconds.optional(),
    rounds: rounds.optional(),
    canvasWidth: roomSide.optional(),
    canvasHeight: roomSide.optional(),
    backgroundColor: hexColor.optional(),
  })
  .strict();
export type CreateRoomInput = z.input<typeof CreateRoomInput>;

export const JoinRoomInput = z.object({ code: z.string().max(200) }).strict();

export const RoomActionInput = z.discriminatedUnion("action", [
  z
    .object({
      action: z.literal("settings"),
      name: roomName.optional(),
      mode: z.enum(ROOM_MODES).optional(),
      roundMinutes: roundMinutes.optional(),
      roundSeconds: roundSeconds.optional(),
      rounds: rounds.optional(),
      canvasWidth: roomSide.optional(),
      canvasHeight: roomSide.optional(),
      backgroundColor: hexColor.optional(),
    })
    .strict(),
  z.object({ action: z.literal("start") }).strict(),
  z.object({ action: z.literal("next") }).strict(),
  z.object({ action: z.literal("pause") }).strict(),
  z.object({ action: z.literal("resume") }).strict(),
  z.object({ action: z.literal("end") }).strict(),
  z.object({ action: z.literal("leave") }).strict(),
  z.object({ action: z.literal("remove"), userId: objectIdString }).strict(),
  /** Host: let someone who asked after the start in, or turn them away. */
  z.object({ action: z.literal("admit"), userId: objectIdString }).strict(),
  z.object({ action: z.literal("decline"), userId: objectIdString }).strict(),
  /** Nothing changes; the round clock is brought up to date (clients call it at 0:00). */
  z.object({ action: z.literal("tick") }).strict(),
]);
export type RoomActionInput = z.infer<typeof RoomActionInput>;

export const RoomParticipantDTO = z.object({
  userId: z.string(),
  name: z.string(),
  image: z.string().nullable(),
  color: z.string(),
  canvasId: z.string().nullable(),
});
export type RoomParticipantDTO = z.infer<typeof RoomParticipantDTO>;

export const RoomDTO = z.object({
  id: z.string(),
  code: z.string(),
  name: z.string(),
  mode: z.enum(ROOM_MODES),
  status: z.enum(ROOM_STATUSES),
  hostId: z.string(),
  settings: z.object({
    /** Turn length (relay), seconds. */
    roundSeconds: z.number(),
    rounds: z.number(),
    canvasWidth: z.number(),
    canvasHeight: z.number(),
    backgroundColor: z.string(),
  }),
  participants: z.array(RoomParticipantDTO),
  /** People waiting for the host to let them in (after the start). */
  requests: z
    .array(z.object({ userId: z.string(), name: z.string(), image: z.string().nullable() }))
    .default([]),
  round: z.number(),
  totalRounds: z.number(),
  roundEndsAt: z.string().nullable(),
  pausedRemainingMs: z.number().nullable(),
  startedAt: z.string().nullable(),
  endedAt: z.string().nullable(),
  expiresAt: z.string(),
  /** Server clock when this was sent: clients count down against it, not their own clock. */
  serverNow: z.string(),
  rev: z.number(),
});
export type RoomDTO = z.infer<typeof RoomDTO>;

/** What someone with the code (not yet in the room) may see before joining. */
export const RoomPreviewDTO = z.object({
  code: z.string(),
  name: z.string(),
  mode: z.enum(ROOM_MODES),
  status: z.enum(ROOM_STATUSES),
  hostName: z.string(),
  people: z.number(),
  joinable: z.boolean(),
  /** Started already: joining means asking the host. */
  needsApproval: z.boolean().default(false),
  /** Your request, if you asked. */
  request: z.enum(["pending", "declined"]).nullable().default(null),
});
export type RoomPreviewDTO = z.infer<typeof RoomPreviewDTO>;

export const RoomResponse = z.object({ room: RoomDTO });
/** Joining: you're in (room), or you asked and wait for the host (pending). */
export const JoinResponse = z.union([
  z.object({ room: RoomDTO }),
  z.object({ pending: z.literal(true), code: z.string() }),
]);
export type JoinResponse = z.infer<typeof JoinResponse>;
export const RoomListResponse = z.object({ rooms: z.array(RoomDTO) });
