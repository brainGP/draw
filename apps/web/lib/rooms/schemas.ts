import { WORD_CATEGORY_NAMES, type WordCategory } from "@/lib/games/words";
import { z } from "zod";
import "@/lib/zod-browser";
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

/**
 * Control characters (line breaks included: a room's name goes into reminder emails'
 * subject lines) and the invisible marks that reverse how text reads, which can make a name
 * look like something else.
 */
const UNSAFE_NAME_CHARS = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/;

export const roomName = z
  .string()
  .trim()
  .min(1, "Give the room a name")
  .max(60, "Room names are at most 60 characters")
  .refine((v) => !UNSAFE_NAME_CHARS.test(v), "Room names can't contain invisible characters");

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

/** Word categories for the party games (none: all). */
const categories = z
  .array(z.enum(WORD_CATEGORY_NAMES as [WordCategory, ...WordCategory[]]))
  .max(WORD_CATEGORY_NAMES.length);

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
    categories: categories.optional(),
  })
  .strict();
export type CreateRoomInput = z.input<typeof CreateRoomInput>;

/** A room's optional passcode: 4 digits. */
export const roomPasscode = z.string().regex(/^\d{4}$/, "Passcodes are 4 digits");

export const JoinRoomInput = z
  .object({
    code: z.string().max(200),
    /** Rooms with a passcode: the 4 digits, to go straight in. */
    passcode: roomPasscode.optional(),
    /** Rooms with a passcode: no passcode, ask the host instead. */
    ask: z.boolean().optional(),
  })
  .strict();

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
      categories: categories.optional(),
    })
    .strict(),
  z.object({ action: z.literal("start") }).strict(),
  z.object({ action: z.literal("next") }).strict(),
  z.object({ action: z.literal("pause") }).strict(),
  z.object({ action: z.literal("resume") }).strict(),
  z.object({ action: z.literal("end") }).strict(),
  /** Host, once it's over: back to the waiting room with everyone, for another game. */
  z.object({ action: z.literal("again") }).strict(),
  z.object({ action: z.literal("leave") }).strict(),
  z.object({ action: z.literal("remove"), userId: objectIdString }).strict(),
  /** Host: turn the passcode on (4 digits) or off (null). */
  z.object({ action: z.literal("passcode"), passcode: roomPasscode.nullable() }).strict(),
  /** Host: let someone who asked in, or turn them away. */
  z.object({ action: z.literal("admit"), userId: objectIdString }).strict(),
  z.object({ action: z.literal("decline"), userId: objectIdString }).strict(),
  /** Party games (lib/games). */
  z
    .object({
      action: z.literal("vote"),
      /** Draw Battle: a canvas id; Impostor: a user id. */
      target: z.string().regex(/^[a-f0-9]{24}$/i),
      stars: z.number().int().min(1).max(5).optional(),
    })
    .strict(),
  z.object({ action: z.literal("guess"), text: z.string().trim().min(1).max(60) }).strict(),
  z.object({ action: z.literal("submit"), text: z.string().max(140) }).strict(),
  z.object({ action: z.literal("done") }).strict(),
  z.object({ action: z.literal("reveal-next") }).strict(),
  /** Impostor, on a tie, each player: vote again between the tied people, or draw one more round. */
  z.object({ action: z.literal("tie-break"), choice: z.enum(["vote", "draw"]) }).strict(),
  /** Nothing changes; the round clock is brought up to date (clients call it at 0:00). */
  z.object({ action: z.literal("tick") }).strict(),
]);
export type RoomActionInput = z.infer<typeof RoomActionInput>;

const BookEntryDTO = z.object({
  step: z.number(),
  by: z.string(),
  text: z.string().nullable(),
  canvasId: z.string().nullable(),
});

/** One person's view of a party game (lib/games/view.ts makes it). */
export const GameDTO = z.object({
  phase: z.string(),
  phaseEndsAt: z.string().nullable(),
  step: z.number(),
  totalSteps: z.number(),
  /** Who finished the current phase (not what they did). */
  done: z.array(z.string()),
  /** Battle: everyone; Impostor: everyone but the impostor (until the end). */
  word: z.string().nullable(),
  category: z.string().nullable(),
  /** Impostor: your role. */
  role: z.enum(["artist", "impostor"]).nullable(),
  /** Impostor: whose turn it is, and the order. */
  turnUserId: z.string().nullable(),
  order: z.array(z.string()),
  /** Impostor: strokes each person draws in their turn. */
  strokesPerTurn: z.number().default(1),
  /** Impostor: the people tied, while the tie is settled or voted on again (else empty). */
  runoff: z.array(z.string()).default([]),
  /** Impostor: how a tie was settled ("vote" again, "draw" one more round), or null. */
  tieBreak: z.enum(["vote", "draw"]).nullable().default(null),
  /** Impostor, while a tie is settled: who picked what (open to everyone). */
  tieVotes: z.array(z.object({ by: z.string(), choice: z.enum(["vote", "draw"]) })).default([]),
  /** Your own votes (battle: target canvas + stars; impostor: target user). */
  myVotes: z.array(z.object({ target: z.string(), stars: z.number() })),
  /** Telephone: what you do this step. */
  task: z
    .object({
      kind: z.enum(["write", "draw", "guess"]),
      book: z.number(),
      /** The sentence to draw (draw), or null. */
      prompt: z.string().nullable(),
      /** The drawing to describe (guess), or null. */
      promptCanvasId: z.string().nullable(),
      /** Your canvas this step (draw). */
      canvasId: z.string().nullable(),
      /** What you sent so far (write, guess). */
      text: z.string().nullable(),
    })
    .nullable(),
  /** Telephone: the books shown so far (reveal), all of them at the end. */
  books: z.array(
    z.object({ book: z.number(), starter: z.string(), entries: z.array(BookEntryDTO) }),
  ),
  revealBook: z.number(),
  revealStep: z.number(),
  /** At the end only. */
  results: z
    .object({
      /** Battle: ranked; ties share a place. */
      ranking: z.array(
        z.object({
          userId: z.string(),
          canvasId: z.string(),
          average: z.number(),
          votes: z.number(),
          place: z.number(),
        }),
      ),
      /** Impostor. */
      impostorId: z.string().nullable(),
      word: z.string().nullable(),
      accused: z.string().nullable(),
      caught: z.boolean(),
      guess: z.string().nullable(),
      guessedRight: z.boolean(),
      winner: z.enum(["artists", "impostor"]).nullable(),
      accusations: z.array(z.object({ by: z.string(), target: z.string() })),
    })
    .nullable(),
});
export type GameDTO = z.infer<typeof GameDTO>;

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
    /** Party games: word categories in play (empty: all). */
    categories: z.array(z.string()).default([]),
  }),
  participants: z.array(RoomParticipantDTO),
  /**
   * People waiting for the host to let them in. `quiet`: asked while the room had a
   * passcode (listed for the host, no pop-up).
   */
  requests: z
    .array(
      z.object({
        userId: z.string(),
        name: z.string(),
        image: z.string().nullable(),
        quiet: z.boolean().default(false),
      }),
    )
    .default([]),
  /** Whether joining needs the passcode (or the host's yes). */
  locked: z.boolean().default(false),
  /** The passcode itself: the host's view only (null for everyone else). */
  passcode: z.string().nullable().default(null),
  round: z.number(),
  totalRounds: z.number(),
  roundEndsAt: z.string().nullable(),
  pausedRemainingMs: z.number().nullable(),
  startedAt: z.string().nullable(),
  endedAt: z.string().nullable(),
  expiresAt: z.string(),
  /** Party games: what this person may see of the game (secrets differ per person). */
  game: GameDTO.nullable().default(null),
  /** Server clock when this was sent: clients count down against it, not their own clock. */
  serverNow: z.string(),
  rev: z.number(),
  /**
   * The room's canvases as they look now (thumbnails), only those you may see: for its card
   * in your rooms list. Empty elsewhere, and before anything is drawn.
   */
  previews: z.array(z.object({ canvasId: z.string(), url: z.string() })).default([]),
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
  /** The room has a passcode: enter it, or ask the host. */
  locked: z.boolean().default(false),
  /** Your request, if you asked. */
  request: z.enum(["pending", "declined"]).nullable().default(null),
});
export type RoomPreviewDTO = z.infer<typeof RoomPreviewDTO>;

export const RoomResponse = z.object({ room: RoomDTO });
/** Joining: you're in (room), or you asked and wait for the host (pending). */
export const JoinResponse = z.union([
  z.object({ room: RoomDTO }),
  z.object({ pending: z.literal(true), code: z.string() }),
  /** The room has a passcode and none was given: ask for it (or to ask the host). */
  z.object({ passcode: z.literal(true), code: z.string() }),
]);
export type JoinResponse = z.infer<typeof JoinResponse>;
export const RoomListResponse = z.object({ rooms: z.array(RoomDTO) });
