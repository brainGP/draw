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
    /** Asked while the room had a passcode: listed for the host, without a pop-up. */
    quiet: { type: Boolean, default: false },
  },
  { _id: false },
);

/**
 * A party game's state (lib/games). Secrets (`word`, `impostorId`, everyone's entries and
 * votes) live here and leave the server only through `gameView`, per person.
 */
const GameSchema = new Schema(
  {
    phase: { type: String, required: true },
    phaseStartedAt: { type: Date, required: true },
    /** Null: the phase waits for the host (telephone reveal). */
    phaseEndsAt: { type: Date, default: null },
    /** Impostor: the turn number; telephone: the step number. */
    step: { type: Number, default: 0 },
    totalSteps: { type: Number, default: 0 },
    word: { type: String, default: null },
    category: { type: String, default: null },
    impostorId: { type: String, default: null },
    /** Impostor: the drawing order (user ids). */
    order: { type: [String], default: [] },
    /** Who finished the current phase or step. */
    done: { type: [String], default: [] },
    votes: {
      type: [
        new Schema(
          { by: String, target: String, stars: { type: Number, default: 0 } },
          { _id: false },
        ),
      ],
      default: [],
    },
    /** Telephone: one per book and step (text, or a canvas for drawing steps). */
    entries: {
      type: [
        new Schema(
          {
            book: Number,
            step: Number,
            by: String,
            text: { type: String, default: null },
            canvasId: { type: String, default: null },
          },
          { _id: false },
        ),
      ],
      default: [],
    },
    guess: { type: String, default: null },
    /** Telephone reveal: how far the host has shown (book, then step within it). */
    revealBook: { type: Number, default: 0 },
    revealStep: { type: Number, default: 0 },
    /** Impostor: the people tied for most votes, while the vote is taken again. */
    runoff: { type: [String], default: [] },
    /** Impostor: how a tie was settled ("vote" again or "draw" one more round), or null. */
    tieBreak: { type: String, default: null },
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
      /** Party games: word categories to draw from (none: all of them). */
      categories: { type: [String], default: undefined },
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
    /**
     * Join requests: after the start (shared and side-by-side rooms), or from people without
     * the passcode (any time).
     */
    requests: { type: [JoinRequestSchema], default: [] },
    /**
     * The host's optional 4-digit passcode. With it on, the room code alone doesn't let
     * anyone in: they enter the passcode, or ask and the host admits them. Only the host
     * is ever sent it.
     */
    passcode: { type: String, match: /^\d{4}$/, default: null },
    /** Wrong passcodes per person: after a few, they can only ask the host. */
    passcodeTries: {
      type: [
        new Schema(
          {
            userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
            fails: { type: Number, default: 0 },
          },
          { _id: false },
        ),
      ],
      default: [],
    },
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
    /** Party games only (battle, impostor, telephone). */
    game: { type: GameSchema, default: null },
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
