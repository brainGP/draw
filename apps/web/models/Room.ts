import { Schema, model, models, type InferSchemaType, type Model } from "mongoose";
import {
  ROOM_MAX_PARTICIPANTS,
  ROOM_MODES,
  ROOM_STATUSES,
  ROUND_MINUTES_DEFAULT,
  ROUND_MINUTES_MAX,
  ROUND_MINUTES_MIN,
  ROUND_SECONDS_MAX,
  ROUND_SECONDS_MIN,
  ROUNDS_MAX,
} from "@/lib/rooms/constants";

const ParticipantSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    /** Shown to the others; copied at join so the room never needs a user lookup. */
    name: { type: String, default: "" },
    image: { type: String, default: null },
    color: { type: String, required: true },
    joinedAt: { type: Date, default: () => new Date() },
    /** This person's canvas once the room starts (shared mode: the one shared canvas). */
    canvasId: { type: Schema.Types.ObjectId, ref: "Project", default: null },
  },
  { _id: false },
);

/** Someone who asked to join after the start; the host admits or declines them. */
const JoinRequestSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    name: { type: String, default: "" },
    image: { type: String, default: null },
    at: { type: Date, default: () => new Date() },
    status: { type: String, enum: ["pending", "declined"], default: "pending" },
  },
  { _id: false },
);

/**
 * A draw-together room (docs/REALTIME_COLLABORATION_DESIGN.md, "As built"). The canvases
 * are ordinary projects with `roomId` set; this document holds who is in the room, the mode
 * and, for the relay game, the round clock. `rev` is bumped on every change so concurrent
 * writers (two clients advancing the same round) can use it as a compare-and-set guard.
 */
const RoomSchema = new Schema(
  {
    code: { type: String, required: true },
    name: { type: String, required: true, trim: true, maxlength: 60 },
    hostId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    mode: { type: String, enum: ROOM_MODES, required: true },
    settings: {
      roundMinutes: {
        type: Number,
        min: ROUND_MINUTES_MIN,
        max: ROUND_MINUTES_MAX,
        default: ROUND_MINUTES_DEFAULT,
      },
      /** Turn length in seconds; when missing (older rooms), `roundMinutes` counts. */
      roundSeconds: { type: Number, min: ROUND_SECONDS_MIN, max: ROUND_SECONDS_MAX },
      /** 0 = one round per player. */
      rounds: { type: Number, min: 0, max: ROUNDS_MAX, default: 0 },
      canvasWidth: { type: Number, required: true },
      canvasHeight: { type: Number, required: true },
      backgroundColor: { type: String, match: /^#[0-9a-f]{6}$/, default: "#ffffff" },
    },
    status: { type: String, enum: ROOM_STATUSES, default: "lobby" },
    participants: {
      type: [ParticipantSchema],
      default: [],
      validate: {
        validator: (v: unknown[]) => v.length <= ROOM_MAX_PARTICIPANTS,
        message: `At most ${ROOM_MAX_PARTICIPANTS} people`,
      },
    },
    /** Join requests after the start (shared and side-by-side rooms). */
    requests: { type: [JoinRequestSchema], default: [] },
    round: { type: Number, default: 0 },
    totalRounds: { type: Number, default: 0 },
    roundEndsAt: { type: Date, default: null },
    /** While paused: what was left of the round. */
    pausedRemainingMs: { type: Number, default: null },
    startedAt: { type: Date, default: null },
    endedAt: { type: Date, default: null },
    /** The code stops working after this; the room document is then removed (TTL). */
    expiresAt: { type: Date, required: true },
    rev: { type: Number, default: 0 },
  },
  { timestamps: true, collection: "rooms", versionKey: false, autoIndex: false, autoCreate: false },
);

// Join by code.
RoomSchema.index({ code: 1 }, { unique: true });
// "Your rooms" on the canvases page.
RoomSchema.index({ "participants.userId": 1, updatedAt: -1 });
// Expired rooms are removed (their canvases stay: they are ordinary projects).
RoomSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export type RoomDoc = InferSchemaType<typeof RoomSchema>;

export const Room: Model<RoomDoc> = (models.Room as Model<RoomDoc>) ?? model("Room", RoomSchema);
