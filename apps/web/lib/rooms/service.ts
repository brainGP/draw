import "server-only";
import { timingSafeEqual } from "node:crypto";
import { trusted, Types, type ClientSession } from "mongoose";
import { ApiError } from "@/lib/api/errors";
import { gateOwner } from "@/lib/billing/gate";
import type { CurrentUser } from "@/lib/auth/session";
import { connectDB } from "@/lib/db/connect";
import {
  addRoomCollaborator,
  assertSharingAllowed,
  createRoomCanvases,
  inTransaction,
  setRoomCollaboratorRole,
  type RoomCanvasSpec,
} from "@/lib/projects/service";
import { seedRoomCanvases } from "@/lib/sync/canvas-store";
import { Room, type RoomDoc } from "@/models/Room";
import { Project } from "@/models/Project";
import { roleFor } from "@/lib/projects/authz";
import { generateRoomCode, normalizeRoomCode } from "./codes";
import {
  battleShowing,
  bookHandler,
  bookOf,
  entryAt,
  GAME_SECONDS_DEFAULT,
  nextPhase,
  phaseDue,
  canSeeCanvas,
  revealNext,
  startGame,
  stepKind,
  turnUser,
  type GameState,
  type PhaseEffects,
} from "@/lib/games/game";
import { gameCtxOf, gameStateOf, storedGame, type StoredGame } from "@/lib/games/stored";
import { gameView } from "@/lib/games/view";
import {
  isGameMode,
  MIN_PLAYERS,
  MODE_LABEL,
  PARTICIPANT_COLORS,
  ROOM_MAX_PARTICIPANTS,
  ROUND_GRACE_MS,
  ROOM_IDLE_MS,
  ROOM_KEEPALIVE_SLACK_MS,
  expiryFor,
  ROUND_MINUTES_DEFAULT,
  ROUND_SECONDS_DEFAULT,
  roundSecondsOf,
} from "./constants";
import { advance, resolveRounds, type ScheduleRoom } from "./schedule";
import { CreateRoomInput, RoomActionInput, type RoomDTO, type RoomPreviewDTO } from "./schemas";

type Participant = {
  userId: Types.ObjectId;
  name: string;
  image: string | null;
  color: string;
  joinedAt: Date;
  canvasId: Types.ObjectId | null;
};
type JoinRequest = {
  userId: Types.ObjectId;
  name: string;
  image: string | null;
  at: Date;
  status: "pending" | "declined";
  quiet?: boolean;
};
export type LeanRoom = Omit<
  RoomDoc,
  "participants" | "requests" | "game" | "passcode" | "passcodeTries"
> & {
  _id: Types.ObjectId;
  participants: Participant[];
  requests?: JoinRequest[];
  passcode?: string | null;
  passcodeTries?: { userId: Types.ObjectId; fails: number }[];
  game?: StoredGame | null;
  createdAt: Date;
  updatedAt: Date;
};

const DEFAULT_CANVAS = { width: 1920, height: 1080 };
const DEFAULT_ROOM_NOUN = {
  shared: "drawing room",
  "side-by-side": "studio",
  relay: "relay game",
  battle: "draw battle",
  impostor: "impostor game",
  telephone: "telephone game",
} as const;

function roomOid(id: string): Types.ObjectId {
  if (!/^[a-f0-9]{24}$/i.test(id)) throw ApiError.notFound("Room not found");
  return new Types.ObjectId(id);
}

/**
 * The name the others see: the person's username, or (before they've picked one) their
 * account name. Copied into the room at join; `renameInRooms` updates it.
 */
export function displayName(user: Pick<CurrentUser, "name" | "email" | "username">): string {
  if (user.username) return user.username;
  return (user.name ?? user.email.split("@")[0] ?? "Someone").trim().slice(0, 40) || "Someone";
}

/**
 * After a username change: the new name everywhere the person is listed in a room that is
 * still going (participant or pending join request). Ended rooms keep the old name, like a
 * signature on a finished drawing.
 */
export { renameInRooms } from "./rename";

/* -------------------------------------------------------------------- DTOs */

/**
 * The room as `viewer` may see it. A party game's secrets differ per person, so the game
 * part is made per viewer (`gameView`); without a viewer it is left out.
 */
export function toRoomDTO(r: LeanRoom, now = new Date(), viewer?: string): RoomDTO {
  const ctx = gameCtxOf(r);
  const state = ctx ? gameStateOf(r) : null;
  return {
    id: r._id.toString(),
    code: r.code,
    name: r.name,
    mode: r.mode,
    status: r.status,
    hostId: r.hostId.toString(),
    settings: {
      roundSeconds: roundSecondsOf(r.settings),
      rounds: r.settings?.rounds ?? 0,
      canvasWidth: r.settings?.canvasWidth ?? DEFAULT_CANVAS.width,
      canvasHeight: r.settings?.canvasHeight ?? DEFAULT_CANVAS.height,
      backgroundColor: r.settings?.backgroundColor ?? "#ffffff",
      categories: [...(r.settings?.categories ?? [])],
    },
    participants: r.participants.map((p) => ({
      userId: p.userId.toString(),
      name: p.name || "Someone",
      image: p.image ?? null,
      color: p.color,
      canvasId: p.canvasId ? p.canvasId.toString() : null,
    })),
    requests: (r.requests ?? [])
      .filter((q) => q.status === "pending")
      .map((q) => ({
        userId: q.userId.toString(),
        name: q.name || "Someone",
        image: q.image ?? null,
        quiet: !!q.quiet,
      })),
    locked: !!r.passcode,
    passcode: viewer && viewer === r.hostId.toString() ? (r.passcode ?? null) : null,
    round: r.round ?? 0,
    totalRounds: r.totalRounds ?? 0,
    roundEndsAt: r.roundEndsAt ? r.roundEndsAt.toISOString() : null,
    pausedRemainingMs: r.pausedRemainingMs ?? null,
    startedAt: r.startedAt ? r.startedAt.toISOString() : null,
    endedAt: r.endedAt ? r.endedAt.toISOString() : null,
    expiresAt: r.expiresAt.toISOString(),
    game: ctx && state && viewer ? gameView(state, ctx, viewer) : null,
    serverNow: now.toISOString(),
    rev: r.rev ?? 0,
    previews: [],
  };
}

/** Canvas thumbnails a room card may show. */
const PREVIEWS_MAX = 4;

/** The schedule's view of a room (string ids, epoch ms). */
export function scheduleOf(r: LeanRoom): ScheduleRoom {
  return {
    mode: r.mode,
    status: r.status,
    participants: r.participants.map((p) => ({
      userId: p.userId.toString(),
      canvasId: p.canvasId ? p.canvasId.toString() : null,
    })),
    round: r.round ?? 0,
    totalRounds: r.totalRounds ?? 0,
    roundMs: roundSecondsOf(r.settings) * 1000,
    roundEndsAt: r.roundEndsAt ? r.roundEndsAt.getTime() : null,
  };
}

function isParticipant(r: LeanRoom, userId: string) {
  return r.participants.some((p) => p.userId.toString() === userId);
}

/* --------------------------------------------------------------- loading */

/**
 * A room past its `expiresAt` is closed for good, even before MongoDB's TTL monitor deletes
 * it (that can take a minute or more). Every write that moves `expiresAt` also carries this
 * condition, so a room read just before it closed can't be brought back by an action, a
 * clock tick or drawing.
 */
const stillOpen = (now = new Date()) => ({ expiresAt: trusted({ $gt: now }) });
const isClosed = (room: { expiresAt: Date }) => room.expiresAt.getTime() <= Date.now();

/**
 * Reads a room and brings a running relay's clock up to date: rounds that ran out are
 * advanced (compare-and-set on `rev`, so many clients asking at 0:00 advance it once) and
 * the game ends after its last round.
 */
export async function loadRoomFresh(
  roomId: Types.ObjectId,
  now = new Date(),
): Promise<LeanRoom | null> {
  await connectDB();
  for (let attempt = 0; attempt < 4; attempt++) {
    const room = await Room.findById(roomId).lean<LeanRoom>();
    // Closed (past expiresAt) reads the same as deleted.
    if (!room || isClosed(room)) return null;
    if (isGameMode(room.mode)) return freshGame(room, now);
    if (room.mode !== "relay" || room.status !== "live") return room;
    const s = scheduleOf(room);
    const a = advance(s, now.getTime());
    if (!a.changed) return room;
    if (a.ended) {
      const ended = await finishRoom(room, now);
      if (ended) return ended;
      continue;
    }
    const updated = await Room.findOneAndUpdate(
      { _id: room._id, rev: room.rev, ...stillOpen() },
      {
        $set: {
          round: a.round,
          roundEndsAt: new Date(a.roundEndsAt!),
          expiresAt: expiryFor(room.status, Date.now()),
        },
        $inc: { rev: 1 },
      },
      { returnDocument: "after" },
    ).lean<LeanRoom>();
    if (updated) return updated;
  }
  const last = await Room.findById(roomId).lean<LeanRoom>();
  return last && !isClosed(last) ? last : null;
}

/**
 * Drawing in a started room keeps it open: its close moves to a month from now, written only
 * once it is within a day of that (at most one write a day per room: every room write is
 * sent to everyone in it). `room` is the room as just read.
 */
export async function keepRoomOpen(room: LeanRoom, now = new Date()): Promise<void> {
  if (room.status !== "live" && room.status !== "paused") return;
  if (room.expiresAt.getTime() <= now.getTime()) return;
  const due = now.getTime() + ROOM_IDLE_MS - ROOM_KEEPALIVE_SLACK_MS;
  if (room.expiresAt.getTime() >= due) return;
  await Room.updateOne(
    {
      _id: room._id,
      status: trusted({ $in: ["live", "paused"] }),
      // Never past its close: a room that already closed stays closed.
      expiresAt: trusted({ $gt: now, $lt: new Date(due) }),
    },
    { $set: { expiresAt: expiryFor("live", now) } },
  ).catch(() => {});
}

/** Ends a room (compare-and-set). Relay canvases go back to their starters. */
async function finishRoom(
  room: LeanRoom,
  now: Date,
  session?: ClientSession,
): Promise<LeanRoom | null> {
  const ended = await Room.findOneAndUpdate(
    { _id: room._id, rev: room.rev, ...stillOpen(), status: trusted({ $ne: "ended" }) },
    {
      $set: {
        status: "ended",
        endedAt: now,
        roundEndsAt: null,
        pausedRemainingMs: null,
        expiresAt: expiryFor("ended", now),
      },
      $inc: { rev: 1 },
    },
    { returnDocument: "after", session },
  ).lean<LeanRoom>();
  if (ended && (ended.mode === "relay" || ended.mode === "impostor")) {
    await setRoomCollaboratorRole(
      ended.participants.map((p) => p.canvasId).filter((c): c is Types.ObjectId => !!c),
      "viewer",
      session,
    );
  }
  return ended;
}

/* ----------------------------------------------------------------- games */

/** A CAS lost inside a transaction: abort it (nothing it did is kept). */
class LostRace extends Error {}

const roomSettingsOf = (room: LeanRoom) => ({
  canvasWidth: room.settings?.canvasWidth ?? DEFAULT_CANVAS.width,
  canvasHeight: room.settings?.canvasHeight ?? DEFAULT_CANVAS.height,
  backgroundColor: room.settings?.backgroundColor ?? "#ffffff",
});

/** Creates room canvases and their first state (inside the caller's transaction). */
async function createCanvasesWithFirstState(
  specs: RoomCanvasSpec[],
  session: ClientSession,
  roomId: Types.ObjectId,
  now: Date,
): Promise<Types.ObjectId[]> {
  if (specs.length === 0) return [];
  const ids = await createRoomCanvases(specs, session);
  await seedRoomCanvases(
    specs.map((s, i) => ({
      projectId: ids[i],
      roomId,
      by: s.ownerId,
      width: s.canvasWidth,
      height: s.canvasHeight,
      backgroundColor: s.backgroundColor,
      createdAt: now,
    })),
    session,
  );
  return ids;
}

/**
 * Lets people see game canvases as a phase opens them (battle vote, telephone steps, the
 * reveal). Adding a viewer twice is a no-op, so a lost race repeating it is harmless.
 */
async function openGameCanvases(
  room: LeanRoom,
  state: GameState,
  effects: PhaseEffects,
  session: ClientSession,
) {
  const ctx = gameCtxOf(room)!;
  const grants: [string, string][] = [];
  const everyone = ctx.players.map((p) => p.userId);
  if (effects.openBattleCanvases) {
    for (const p of ctx.players) {
      if (!p.canvasId) continue;
      for (const u of everyone) if (u !== p.userId) grants.push([p.canvasId, u]);
    }
  }
  if (effects.shareTelephoneStep !== undefined) {
    const step = effects.shareTelephoneStep;
    for (let b = 0; b < ctx.players.length; b++) {
      const prev = entryAt(state, b, step - 1);
      if (prev?.canvasId) grants.push([prev.canvasId, bookHandler(ctx, b, step)]);
    }
  }
  if (effects.openTelephoneCanvases) {
    for (const e of state.entries) {
      if (!e.canvasId) continue;
      for (const u of everyone) if (u !== e.by) grants.push([e.canvasId, u]);
    }
  }
  // MongoDB transactions must execute their operations sequentially.
  for (const [projectId, userId] of grants) {
    await addRoomCollaborator(
      new Types.ObjectId(projectId),
      new Types.ObjectId(userId),
      "viewer",
      room.hostId,
      session,
    );
  }
}

/**
 * Moves a live game to its next phase (when it's due, or now with `force`): one phase per
 * call, compare-and-set on `rev`. Returns the room unchanged when nothing was due, the
 * updated room, or null when someone else changed it first (read it again).
 */
async function advanceGameRoom(room: LeanRoom, now: Date, force = false): Promise<LeanRoom | null> {
  const ctx = gameCtxOf(room);
  const state = gameStateOf(room);
  if (!ctx || !state || room.status !== "live" || state.phase === "results") return room;
  const t = now.getTime();
  if (!force && !phaseDue(state, ctx, t)) return room;
  // Ended on the clock: the next phase starts when this one ended (missed phases catch up).
  const at = !force && state.phaseEndsAt !== null && t >= state.phaseEndsAt ? state.phaseEndsAt : t;
  const moved = nextPhase(state, ctx, at);
  let next = moved.state;
  const { effects } = moved;
  const write = (session?: ClientSession) => {
    const set: Record<string, unknown> = {
      game: storedGame(next),
      expiresAt: expiryFor(effects.end ? "ended" : "live", now),
    };
    if (effects.end) {
      Object.assign(set, {
        status: "ended",
        endedAt: now,
        roundEndsAt: null,
        pausedRemainingMs: null,
      });
    }
    return Room.findOneAndUpdate(
      { _id: room._id, rev: room.rev, ...stillOpen(), status: "live" },
      { $set: set, $inc: { rev: 1 } },
      { returnDocument: "after", session },
    ).lean<LeanRoom>();
  };

  let updated: LeanRoom | null;
  if (effects.createTelephoneCanvases !== undefined) {
    const step = effects.createTelephoneCanvases;
    updated = await inTransaction(async (session) => {
      const owners = ctx.players.map((_, b) => {
        const by = bookHandler(ctx, b, step);
        return room.participants.find((p) => p.userId.toString() === by)!;
      });
      const ids = await createCanvasesWithFirstState(
        owners.map((o) => ({
          ownerId: o.userId,
          ownerName: o.name,
          name: `${room.name} · ${o.name || "Someone"} · drawing ${Math.ceil(step / 2)}`,
          roomId: room._id,
          ...roomSettingsOf(room),
          collaborators: [],
          addedBy: room.hostId,
        })),
        session,
        room._id,
        now,
      );
      next = {
        ...next,
        entries: [
          ...next.entries,
          ...ids.map((id, b) => ({
            book: b,
            step,
            by: bookHandler(ctx, b, step),
            text: null,
            canvasId: id.toString(),
          })),
        ],
      };
      const res = await write(session);
      if (!res) throw new LostRace();
      return res;
    }).catch((err) => {
      if (err instanceof LostRace) return null;
      throw err;
    });
  } else {
    // Open canvases before the phase shows them, so nobody loads one they can't read yet.
    updated = await inTransaction(async (session) => {
      await openGameCanvases(room, next, effects, session);
      const res = await write(session);
      if (!res) throw new LostRace();
      return res;
    }).catch((err) => {
      if (err instanceof LostRace) return null;
      throw err;
    });
  }
  if (!updated) return null;
  if (effects.end && room.mode === "impostor") {
    await setRoomCollaboratorRole(
      [...new Set(room.participants.map((p) => p.canvasId?.toString()).filter(Boolean))].map(
        (id) => new Types.ObjectId(id!),
      ),
      "viewer",
    );
  }
  return updated;
}

/** Reads through every phase that is due (players away for a while catch up at once). */
async function freshGame(room: LeanRoom, now: Date): Promise<LeanRoom | null> {
  let current: LeanRoom | null = room;
  for (let i = 0; i < 80 && current; i++) {
    const res: LeanRoom | null = await advanceGameRoom(current, now);
    if (res === current) return current;
    current = res ?? (await Room.findById(room._id).lean<LeanRoom>());
  }
  return current;
}

/** Host "End for everyone" in a game: straight to the results, every canvas shown. */
async function endGame(room: LeanRoom, now: Date, outerSession?: ClientSession): Promise<LeanRoom> {
  const state = gameStateOf(room);
  if (!state || room.status === "ended") return (await finishRoom(room, now, outerSession)) ?? room;
  const effects: PhaseEffects =
    room.mode === "battle"
      ? { openBattleCanvases: true }
      : room.mode === "telephone"
        ? { openTelephoneCanvases: true }
        : {};
  const write = async (session: ClientSession) => {
    await openGameCanvases(room, state, effects, session);
    const result = await Room.findOneAndUpdate(
      { _id: room._id, rev: room.rev, ...stillOpen(), status: trusted({ $ne: "ended" }) },
      {
        $set: {
          status: "ended",
          endedAt: now,
          roundEndsAt: null,
          pausedRemainingMs: null,
          expiresAt: expiryFor("ended", now),
          game: storedGame({
            ...state,
            phase: "results",
            phaseEndsAt: null,
            phaseStartedAt: now.getTime(),
          }),
        },
        $inc: { rev: 1 },
      },
      { returnDocument: "after", session },
    ).lean<LeanRoom>();
    if (!result) throw ApiError.conflict("The room changed. Try again.");
    return result;
  };
  const ended = outerSession ? await write(outerSession) : await inTransaction(write);
  if (room.mode === "impostor") {
    const shared = room.participants[0]?.canvasId;
    if (shared) await setRoomCollaboratorRole([shared], "viewer", outerSession);
  }
  return ended;
}

/** Privileged callers must authorize and audit in the supplied transaction. Never revives expiry. */
export async function endRoomInSession(
  id: Types.ObjectId,
  expectedRev: number,
  session: ClientSession,
) {
  if (!session.inTransaction()) throw new Error("Room moderation requires a transaction");
  const room = await Room.findById(id).session(session).lean<LeanRoom>();
  if (!room) throw ApiError.notFound("Room not found");
  if (room.rev !== expectedRev) throw ApiError.conflict("Room changed. Refresh before ending it.");
  if (room.status === "ended") return false;
  const now = new Date();
  if (
    !(room.expiresAt instanceof Date) ||
    !Number.isFinite(room.expiresAt.getTime()) ||
    room.expiresAt <= now
  )
    throw ApiError.conflict("Expired or invalid-expiry rooms cannot be refreshed or ended here.");
  if (isGameMode(room.mode)) await endGame(room, now, session);
  else if (!(await finishRoom(room, now, session))) throw ApiError.conflict("Room changed.");
  return true;
}

type GameMove = Extract<
  RoomActionInput,
  { action: "vote" | "guess" | "submit" | "done" | "reveal-next" | "tie-break" }
>;

/** Tries for one move: everyone in a 16-player game may vote at the same instant. */
const GAME_MOVE_ATTEMPTS = 24;

/**
 * A player's move in a game (vote, guess, submit, done, reveal-next, tie-break). Moves are
 * compare-and-set on the room's revision; when someone else's move landed first, the room is
 * read again and the move applied on top (it's still checked against the new state, so a
 * move that became too late is refused). Without this, most of a room voting together got
 * "The room changed" and lost their vote.
 */
async function gameAction(
  room: LeanRoom,
  userId: string,
  isHost: boolean,
  input: GameMove,
  now: Date,
): Promise<LeanRoom> {
  let current = room;
  for (let attempt = 0; attempt < GAME_MOVE_ATTEMPTS; attempt++) {
    if (attempt > 0) {
      // A little random wait spreads the retries of a crowd apart.
      await new Promise((r) => setTimeout(r, Math.random() * 4 * Math.min(attempt, 6)));
      const fresh = await loadRoomFresh(room._id, new Date());
      if (!fresh) throw ApiError.notFound("Room not found");
      current = fresh;
    }
    const done = await gameActionOnce(current, userId, isHost, input, attempt ? new Date() : now);
    if (done) return done;
  }
  throw ApiError.conflict(ROOM_CHANGED);
}

/** One try at a move; null when the room changed underneath it. */
async function gameActionOnce(
  room: LeanRoom,
  userId: string,
  isHost: boolean,
  input: GameMove,
  now: Date,
): Promise<LeanRoom | null> {
  const ctx = gameCtxOf(room);
  const state = gameStateOf(room);
  if (!ctx || !state) throw ApiError.conflict("This room isn't playing a game");
  if (room.status !== "live") throw ApiError.conflict("The game isn't running");
  const t = now.getTime();
  const tooLate = () => ApiError.conflict("Too late: that part of the game is over");
  let next: GameState;

  switch (input.action) {
    case "vote": {
      if (state.phase !== "vote") throw tooLate();
      if (ctx.mode === "battle") {
        const owner = ctx.players.find((p) => p.canvasId === input.target);
        if (!owner) throw ApiError.badRequest("That drawing isn't in this game");
        if (owner.userId === userId) throw ApiError.badRequest("You can't rate your own drawing");
        // Everyone rates the drawing on screen together; earlier ones are closed.
        if (battleShowing(state, ctx)?.canvasId !== input.target)
          throw ApiError.conflict("That drawing isn't up for rating now");
        if (!input.stars) throw ApiError.badRequest("Pick 1 to 5 stars");
        next = {
          ...state,
          votes: [
            ...state.votes.filter((v) => !(v.by === userId && v.target === input.target)),
            { by: userId, target: input.target, stars: input.stars },
          ],
        };
      } else if (ctx.mode === "impostor") {
        if (!ctx.players.some((p) => p.userId === input.target))
          throw ApiError.badRequest("That person isn't in this game");
        if (input.target === userId) throw ApiError.badRequest("You can't vote for yourself");
        if (state.runoff.length > 0 && !state.runoff.includes(input.target))
          throw ApiError.badRequest("It's a tie: vote for one of the tied players");
        next = {
          ...state,
          votes: [
            ...state.votes.filter((v) => v.by !== userId),
            { by: userId, target: input.target, stars: 0 },
          ],
        };
      } else throw ApiError.badRequest("There's no vote in this game");
      break;
    }

    case "guess": {
      if (ctx.mode !== "impostor" || state.phase !== "guess") throw tooLate();
      if (state.impostorId !== userId) throw ApiError.forbidden("Only the impostor guesses");
      if (state.guess !== null) throw ApiError.conflict("You already guessed");
      next = { ...state, guess: input.text.trim().slice(0, 60) };
      break;
    }

    case "submit": {
      if (ctx.mode !== "telephone") throw ApiError.badRequest("Nothing to write in this game");
      // The current step, or (for a draft sent on the bell) the text step that just ended.
      const grace = t < state.phaseStartedAt + ROUND_GRACE_MS;
      const step =
        (state.phase === "write" || state.phase === "guess") && stepKind(state.step) !== "draw"
          ? state.step
          : grace && state.step > 0 && stepKind(state.step - 1) !== "draw"
            ? state.step - 1
            : -1;
      if (step < 0) throw tooLate();
      const book = bookOf(ctx, userId, step);
      const text = input.text.trim().slice(0, 140) || null;
      next = {
        ...state,
        entries: [
          ...state.entries.filter((e) => !(e.book === book && e.step === step)),
          { book, step, by: userId, text, canvasId: null },
        ],
        done:
          step === state.step && !state.done.includes(userId)
            ? [...state.done, userId]
            : state.done,
      };
      break;
    }

    case "done": {
      const drawing =
        (ctx.mode === "battle" && state.phase === "draw") ||
        (ctx.mode === "telephone" && state.phase === "draw") ||
        (ctx.mode === "impostor" && state.phase === "turns" && turnUser(state) === userId);
      if (!drawing) throw tooLate();
      if (state.done.includes(userId)) return room;
      next = { ...state, done: [...state.done, userId] };
      break;
    }

    case "tie-break": {
      // Everyone picks how to settle a tie; you can change your mind until it's decided.
      if (ctx.mode !== "impostor" || state.phase !== "tie") throw tooLate();
      if (!ctx.players.some((p) => p.userId === userId))
        throw ApiError.forbidden("You're not playing");
      next = {
        ...state,
        votes: [
          ...state.votes.filter((v) => v.by !== userId),
          { by: userId, target: input.choice, stars: 0 },
        ],
      };
      break;
    }

    case "reveal-next": {
      if (!isHost) throw ApiError.forbidden("Only the host can do that");
      if (ctx.mode !== "telephone" || state.phase !== "reveal") throw tooLate();
      const r = revealNext(state, ctx);
      if (r.finished) {
        const res = await advanceGameRoom(room, now, true);
        if (!res) throw ApiError.conflict("The room changed. Try again.");
        return res;
      }
      next = r.state;
      break;
    }
  }

  const updated = await Room.findOneAndUpdate(
    { _id: room._id, rev: room.rev, ...stillOpen(), status: "live" },
    {
      $set: { game: storedGame(next), expiresAt: expiryFor("live", new Date()) },
      $inc: { rev: 1 },
    },
    { returnDocument: "after" },
  ).lean<LeanRoom>();
  if (!updated) return null;
  // Everyone done? The phase moves on now.
  return (await freshGame(updated, now)) ?? updated;
}

async function participantRoom(userId: string, roomId: string): Promise<LeanRoom> {
  const room = await loadRoomFresh(roomOid(roomId));
  // Not in the room looks the same as no room (codes are the only way in).
  if (!room || !isParticipant(room, userId)) throw ApiError.notFound("Room not found");
  return room;
}

export async function getRoom(userId: string, roomId: string): Promise<RoomDTO> {
  return toRoomDTO(await participantRoom(userId, roomId), undefined, userId);
}

/** The room for a participant (used by the stream and write checks). */
export async function getRoomForParticipant(userId: string, roomId: string): Promise<LeanRoom> {
  return participantRoom(userId, roomId);
}

/**
 * By code, for the room page: the full room for a participant, a preview for someone who
 * has the code but hasn't joined, or null when no live room has that code.
 */
export async function findRoomByCode(
  userId: string,
  rawCode: string,
): Promise<{ room: RoomDTO } | { preview: RoomPreviewDTO } | null> {
  const code = normalizeRoomCode(rawCode);
  if (!code) return null;
  await connectDB();
  const found = await Room.findOne({ code, expiresAt: trusted({ $gt: new Date() }) })
    .select({ _id: 1 })
    .lean<{ _id: Types.ObjectId }>();
  if (!found) return null;
  const room = await loadRoomFresh(found._id);
  if (!room) return null;
  if (isParticipant(room, userId)) return { room: toRoomDTO(room, undefined, userId) };
  const host = room.participants.find((p) => p.userId.equals(room.hostId));
  return {
    preview: {
      code: room.code,
      name: room.name,
      mode: room.mode,
      status: room.status,
      hostName: host?.name || "Someone",
      people: room.participants.length,
      joinable: joinableReason(room) === null,
      needsApproval: needsApproval(room),
      locked: !!room.passcode,
      request: room.requests?.find((q) => q.userId.toString() === userId)?.status ?? null,
    },
  };
}

export async function listMyRooms(userId: string): Promise<RoomDTO[]> {
  await connectDB();
  const me = new Types.ObjectId(userId);
  const rooms = await Room.find({
    "participants.userId": me,
    status: trusted({ $ne: "ended" }),
    expiresAt: trusted({ $gt: new Date() }),
  })
    .sort({ updatedAt: -1 })
    .limit(10)
    .lean<LeanRoom[]>();
  const previews = await roomPreviews(rooms, userId);
  return rooms.map((r) => ({ ...toRoomDTO(r, undefined, userId), previews: previews(r) }));
}

/**
 * What each room looks like now, for its card: the latest thumbnails of its canvases, only
 * those `userId` may open (a canvas member) and, in games, may see at this point (a Draw
 * Battle drawing stays hidden until the vote). One query for all the rooms.
 */
async function roomPreviews(rooms: LeanRoom[], userId: string) {
  const canvasesOf = (r: LeanRoom) => [
    ...new Set(r.participants.flatMap((p) => (p.canvasId ? [p.canvasId.toString()] : []))),
  ];
  const ids = [...new Set(rooms.flatMap(canvasesOf))];
  const projects = ids.length
    ? await Project.find({ _id: trusted({ $in: ids.map((id) => new Types.ObjectId(id)) }) })
        .select({ ownerId: 1, collaborators: 1, thumbnailFileId: 1, deletedAt: 1 })
        .lean<
          {
            _id: Types.ObjectId;
            ownerId: Types.ObjectId;
            collaborators?: { userId: Types.ObjectId; role: string }[];
            thumbnailFileId?: Types.ObjectId | null;
            deletedAt?: Date | null;
          }[]
        >()
    : [];
  const byId = new Map(projects.map((p) => [p._id.toString(), p]));
  return (r: LeanRoom) => {
    const ctx = gameCtxOf(r);
    const state = ctx ? gameStateOf(r) : null;
    const out: { canvasId: string; url: string }[] = [];
    for (const id of canvasesOf(r)) {
      const p = byId.get(id);
      if (!p?.thumbnailFileId || p.deletedAt || !roleFor(p, userId)) continue;
      if (ctx && (!state || !canSeeCanvas(state, ctx, userId, id))) continue;
      out.push({ canvasId: id, url: `/api/projects/${id}/thumbnail?v=${p.thumbnailFileId}` });
      if (out.length === PREVIEWS_MAX) break;
    }
    return out;
  };
}

/* --------------------------------------------------------------- changes */

/**
 * Checks, inside `session`'s transaction, that `hostId` may host one more open room. Takes
 * the host's owner gate first (lib/billing/gate.ts): concurrent room creations and plan
 * changes for one host write the same user document, so only one commits at a time and a
 * retried transaction recounts on a fresh snapshot. Both the limit and the count are read
 * here, after the gate, so every retry re-reads them. The plan is judged at the gate's
 * decision moment (decision-time policy, lib/billing/gate.ts), and rooms are counted as open
 * at that same moment.
 */
async function assertCanHostAnother(hostId: Types.ObjectId, session: ClientSession) {
  const plan = await gateOwner(hostId, session);
  if (!plan) throw ApiError.unauthorized();
  const open = await Room.countDocuments({
    hostId,
    status: trusted({ $ne: "ended" }),
    expiresAt: trusted({ $gt: plan.decidedAt }),
  }).session(session);
  const limit = plan.limits.openRooms;
  if (open >= limit) {
    throw ApiError.conflict(
      `You already host ${limit} open rooms. End one before starting another.`,
    );
  }
}

/**
 * A room-code collision: a duplicate-key error that names the unique `code` index in its
 * `keyPattern`. Anything else, including a duplicate key without `keyPattern`, is not one
 * and is passed on, never retried.
 */
export function isCodeCollision(err: unknown): boolean {
  const e = err as { code?: unknown; keyPattern?: unknown } | null;
  if (!e || e.code !== 11000) return false;
  const kp = e.keyPattern;
  return !!kp && typeof kp === "object" && Object.prototype.hasOwnProperty.call(kp, "code");
}

export async function createRoom(user: CurrentUser, raw: unknown): Promise<RoomDTO> {
  const input = CreateRoomInput.parse(raw);
  await connectDB();
  const me = new Types.ObjectId(user.id);
  const name = input.name ?? `${displayName(user)}'s ${DEFAULT_ROOM_NOUN[input.mode]}`;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      // One transaction per attempt: the limit check and the insert commit together. A code
      // collision aborts it (nothing is written) and is retried below with a new code.
      const created = await inTransaction(async (session) => {
        await assertCanHostAnother(me, session);
        const now = new Date();
        const [doc] = await Room.create(
          [
            {
              code: generateRoomCode(),
              name: name.slice(0, 60),
              hostId: me,
              mode: input.mode,
              settings: {
                roundMinutes: input.roundMinutes ?? ROUND_MINUTES_DEFAULT,
                roundSeconds:
                  input.roundSeconds ??
                  (input.roundMinutes
                    ? input.roundMinutes * 60
                    : isGameMode(input.mode)
                      ? GAME_SECONDS_DEFAULT[input.mode]
                      : ROUND_SECONDS_DEFAULT),
                rounds: input.rounds ?? 0,
                canvasWidth: input.canvasWidth ?? DEFAULT_CANVAS.width,
                canvasHeight: input.canvasHeight ?? DEFAULT_CANVAS.height,
                backgroundColor: input.backgroundColor ?? "#ffffff",
                ...(input.categories?.length ? { categories: input.categories } : {}),
              },
              participants: [
                {
                  userId: me,
                  name: displayName(user),
                  image: user.image,
                  color: PARTICIPANT_COLORS[0],
                  joinedAt: now,
                },
              ],
              expiresAt: expiryFor("lobby", now),
            },
          ],
          { session },
        );
        return doc.toObject() as LeanRoom;
      });
      return toRoomDTO(created, undefined, user.id);
    } catch (err) {
      if (isCodeCollision(err)) continue;
      throw err;
    }
  }
  throw new ApiError(503, "SERVICE_UNAVAILABLE", "Couldn't make a room code. Try again.");
}

function joinableReason(room: LeanRoom): string | null {
  if (room.status === "ended") return "This room has ended.";
  if (room.participants.length >= ROOM_MAX_PARTICIPANTS)
    return `This room is full (${ROOM_MAX_PARTICIPANTS} people).`;
  if (room.status !== "lobby" && (room.mode === "relay" || isGameMode(room.mode)))
    return `This ${MODE_LABEL[room.mode].toLowerCase()} has already started. Ask the host to make a new room.`;
  return null;
}

/** After the start, newcomers ask and the host admits them (not in relay games). */
function needsApproval(room: LeanRoom) {
  return room.status === "live" || room.status === "paused";
}

const MAX_REQUESTS = 20;
const ROOM_CHANGED = "The room changed. Try again.";

/**
 * Adds (or renews) this person's request to join. `quiet`: asked while the room has a
 * passcode, so the host sees it listed without a pop-up. False when the room changed first.
 */
async function askHost(
  room: LeanRoom,
  user: CurrentUser,
  me: Types.ObjectId,
  quiet: boolean,
): Promise<boolean> {
  const mine = room.requests?.find((q) => q.userId.equals(me));
  if (mine?.status === "pending" && !!mine.quiet === quiet) return true;
  const others = (room.requests ?? []).filter((q) => !q.userId.equals(me));
  if (others.filter((q) => q.status === "pending").length >= MAX_REQUESTS)
    throw ApiError.conflict("Too many people are waiting to join. Try again soon.");
  const asked = await Room.findOneAndUpdate(
    { _id: room._id, rev: room.rev, ...stillOpen() },
    {
      $set: {
        requests: [
          ...others,
          {
            userId: me,
            name: displayName(user),
            image: user.image,
            at: new Date(),
            status: "pending",
            quiet,
          },
        ],
        expiresAt: expiryFor(room.status, new Date()),
      },
      $inc: { rev: 1 },
    },
    { returnDocument: "after" },
  ).lean<LeanRoom>();
  return !!asked;
}

/** Wrong passcodes someone may enter before they can only ask the host. */
export const PASSCODE_TRIES = 5;

/** Compares two 4-digit passcodes in constant time. */
function samePasscode(given: string, actual: string): boolean {
  const a = Buffer.from(given.padEnd(4).slice(0, 4));
  const b = Buffer.from(actual.padEnd(4).slice(0, 4));
  return given.length === actual.length && timingSafeEqual(a, b);
}

async function recordWrongPasscode(roomId: Types.ObjectId, me: Types.ObjectId) {
  const r = await Room.updateOne(
    { _id: roomId, "passcodeTries.userId": me },
    { $inc: { "passcodeTries.$.fails": 1 } },
  );
  if (r.matchedCount) return;
  await Room.updateOne(
    { _id: roomId, "passcodeTries.userId": trusted({ $ne: me }) },
    { $push: { passcodeTries: { userId: me, fails: 1 } } },
  );
}

type JoinResult =
  { room: RoomDTO } | { pending: true; code: string } | { passcode: true; code: string };

/**
 * Joins by code.
 * - A room with a passcode: the right passcode lets you straight in (before or after the
 *   start); without one you're asked for it (`passcode: true`), or with `ask` you ask the
 *   host, who sees you in the room's list without a pop-up. A few wrong passcodes and you
 *   can only ask.
 * - Without a passcode: the waiting room is open to anyone with the code; after the start
 *   you ask and the host gets a pop-up.
 */
/** Tries for one join (see joinRoom): enough for a full room joining together. */
const ROOM_JOIN_ATTEMPTS = 24;

export async function joinRoom(
  user: CurrentUser,
  rawCode: string,
  opts: { passcode?: string; ask?: boolean } = {},
): Promise<JoinResult> {
  const code = normalizeRoomCode(rawCode);
  if (!code) throw ApiError.badRequest("Room codes are 8 letters and numbers, like K7MQ-2XDP");
  await connectDB();
  const me = new Types.ObjectId(user.id);
  // A whole class may tap the code at once: each join is compare-and-set on the room, so
  // retry (spread out a little) until everyone is in or the room is full.
  for (let attempt = 0; attempt < ROOM_JOIN_ATTEMPTS; attempt++) {
    if (attempt > 0)
      await new Promise((r) => setTimeout(r, Math.random() * 4 * Math.min(attempt, 6)));
    const room = await Room.findOne({
      code,
      expiresAt: trusted({ $gt: new Date() }),
    }).lean<LeanRoom>();
    if (!room) throw ApiError.notFound("No room has that code. Check it and try again.");
    if (isParticipant(room, user.id)) return { room: toRoomDTO(room, undefined, user.id) };
    const why = joinableReason(room);
    if (why) throw ApiError.conflict(why);

    if (room.passcode) {
      if (opts.passcode === undefined) {
        if (!opts.ask) return { passcode: true, code: room.code };
        if (!(await askHost(room, user, me, true))) continue;
        return { pending: true, code: room.code };
      }
      const fails = room.passcodeTries?.find((t) => t.userId.equals(me))?.fails ?? 0;
      if (fails >= PASSCODE_TRIES)
        throw ApiError.forbidden("Too many wrong passcodes. Ask the host to let you in.");
      if (!samePasscode(opts.passcode, room.passcode)) {
        await recordWrongPasscode(room._id, me);
        const left = PASSCODE_TRIES - fails - 1;
        throw ApiError.forbidden(
          left > 0
            ? `That passcode isn't right. ${left} ${left === 1 ? "try" : "tries"} left.`
            : "That passcode isn't right. Ask the host to let you in.",
        );
      }
      // The right passcode: in, as if the host had said yes.
      try {
        const updated = await admit(room, user.id, new Date(), {
          name: displayName(user),
          image: user.image ?? null,
        });
        return { room: toRoomDTO(updated, undefined, user.id) };
      } catch (err) {
        if (err instanceof ApiError && err.message === ROOM_CHANGED) continue;
        throw err;
      }
    }

    if (needsApproval(room)) {
      // Started: ask the host. Asking again after a "no" asks again.
      if (!(await askHost(room, user, me, false))) continue;
      return { pending: true, code: room.code };
    }

    const used = new Set(room.participants.map((p) => p.color));
    const color =
      PARTICIPANT_COLORS.find((c) => !used.has(c)) ??
      PARTICIPANT_COLORS[room.participants.length % PARTICIPANT_COLORS.length];
    const shared = room.status !== "lobby" ? (room.participants[0]?.canvasId ?? null) : null;
    const updated = await inTransaction(async (session) => {
      if (shared) await addRoomCollaborator(shared, me, "editor", room.hostId, session);
      const result = await Room.findOneAndUpdate(
        { _id: room._id, rev: room.rev, ...stillOpen() },
        {
          $push: {
            participants: {
              userId: me,
              name: displayName(user),
              image: user.image,
              color,
              joinedAt: new Date(),
              canvasId: shared,
            },
          },
          $set: { expiresAt: expiryFor(room.status, new Date()) },
          $inc: { rev: 1 },
        },
        { returnDocument: "after", session },
      ).lean<LeanRoom>();
      if (!result) throw ApiError.conflict(ROOM_CHANGED);
      return result;
    }).catch((err) => {
      if (err instanceof ApiError && err.message === ROOM_CHANGED) return null;
      throw err;
    });
    if (!updated) continue;
    return { room: toRoomDTO(updated, undefined, user.id) };
  }
  throw ApiError.conflict("The room is busy. Try again.");
}

export async function roomAction(
  user: CurrentUser,
  roomId: string,
  raw: unknown,
): Promise<RoomDTO> {
  const input = RoomActionInput.parse(raw);
  const room = await participantRoom(user.id, roomId);
  const isHost = room.hostId.toString() === user.id;
  const hostOnly = () => {
    if (!isHost) throw ApiError.forbidden("Only the host can do that");
  };
  const now = new Date();
  const dto = (r: LeanRoom) => toRoomDTO(r, now, user.id);
  const cas = async (
    update: { $set?: Record<string, unknown> } & Record<string, unknown>,
    session?: ClientSession,
  ) => {
    // Anything that happens keeps the room open (for as long as its status after allows).
    const status = String(update.$set?.status ?? room.status);
    const res = await Room.findOneAndUpdate(
      { _id: room._id, rev: room.rev, ...stillOpen() },
      {
        ...update,
        $set: { ...update.$set, expiresAt: expiryFor(status, now) },
        $inc: { rev: 1 },
      },
      { returnDocument: "after", runValidators: true, session },
    ).lean<LeanRoom>();
    if (!res) throw ApiError.conflict("The room changed. Try again.");
    return res;
  };

  switch (input.action) {
    case "vote":
    case "guess":
    case "submit":
    case "done":
    case "reveal-next":
    case "tie-break":
      return dto(await gameAction(room, user.id, isHost, input, now));

    case "tick":
      return dto(room);

    case "settings": {
      hostOnly();
      if (room.status !== "lobby") throw ApiError.conflict("Settings can't change once started");
      const set: Record<string, unknown> = {};
      if (input.name !== undefined) set.name = input.name;
      if (input.mode !== undefined) set.mode = input.mode;
      if (input.roundMinutes !== undefined) set["settings.roundSeconds"] = input.roundMinutes * 60;
      if (input.roundSeconds !== undefined) set["settings.roundSeconds"] = input.roundSeconds;
      for (const k of [
        "roundMinutes",
        "rounds",
        "canvasWidth",
        "canvasHeight",
        "backgroundColor",
        "categories",
      ] as const) {
        if (input[k] !== undefined) set[`settings.${k}`] = input[k];
      }
      return dto(await cas({ $set: set }));
    }

    case "leave": {
      if (room.status !== "lobby") {
        throw ApiError.conflict("The game has started: close the page to stop drawing");
      }
      if (isHost) return dto((await finishRoom(room, now)) ?? room); // host leaving closes it
      return dto(await cas({ $pull: { participants: { userId: new Types.ObjectId(user.id) } } }));
    }

    case "remove": {
      hostOnly();
      if (room.status !== "lobby") throw ApiError.conflict("People can't be removed once started");
      if (input.userId === user.id) throw ApiError.badRequest("Use Leave to leave your own room");
      return dto(
        await cas({ $pull: { participants: { userId: new Types.ObjectId(input.userId) } } }),
      );
    }

    case "passcode": {
      hostOnly();
      if (room.status === "ended") throw ApiError.conflict("This room has ended");
      // Off: everyone starts fresh with their tries.
      return dto(
        await cas({
          $set: {
            passcode: input.passcode,
            ...(input.passcode === null ? { passcodeTries: [] } : {}),
          },
        }),
      );
    }

    case "admit": {
      hostOnly();
      return dto(await admit(room, input.userId, now));
    }

    case "decline": {
      hostOnly();
      const who = new Types.ObjectId(input.userId);
      if (!room.requests?.some((q) => q.userId.equals(who))) return dto(room);
      return dto(
        await cas({
          $set: {
            requests: (room.requests ?? []).map((q) =>
              q.userId.equals(who) ? { ...q, status: "declined" } : q,
            ),
          },
        }),
      );
    }

    case "start":
      hostOnly();
      return dto(await startRoom(room, now));

    case "next": {
      hostOnly();
      if (isGameMode(room.mode)) {
        // Skip ahead: the current phase ends now.
        if (room.status !== "live") throw ApiError.conflict("There's nothing to skip");
        const res = await advanceGameRoom(room, now, true);
        if (!res) throw ApiError.conflict("The room changed. Try again.");
        return dto((await freshGame(res, now)) ?? res);
      }
      if (room.mode !== "relay" || (room.status !== "live" && room.status !== "paused"))
        throw ApiError.conflict("There's no round to skip");
      const s = scheduleOf(room);
      if (room.round + 1 >= s.totalRounds) {
        return dto((await finishRoom(room, now)) ?? room);
      }
      return dto(
        await cas({
          $set: {
            status: "live",
            round: room.round + 1,
            roundEndsAt: new Date(now.getTime() + s.roundMs),
            pausedRemainingMs: null,
          },
        }),
      );
    }

    case "pause": {
      hostOnly();
      if (room.mode !== "relay" || room.status !== "live" || !room.roundEndsAt)
        throw ApiError.conflict("Only a running relay round can be paused");
      return dto(
        await cas({
          $set: {
            status: "paused",
            pausedRemainingMs: Math.max(0, room.roundEndsAt.getTime() - now.getTime()),
            roundEndsAt: null,
          },
        }),
      );
    }

    case "resume": {
      hostOnly();
      if (room.status !== "paused") throw ApiError.conflict("The game isn't paused");
      return dto(
        await cas({
          $set: {
            status: "live",
            roundEndsAt: new Date(now.getTime() + (room.pausedRemainingMs ?? 0)),
            pausedRemainingMs: null,
          },
        }),
      );
    }

    case "again": {
      hostOnly();
      if (room.status !== "ended") throw ApiError.conflict("Finish this game first");
      // Everyone stays; the finished canvases stay with their owners. A fresh waiting room:
      // the host can change the game and settings, then start again. That makes it an open
      // room again, so it counts against the host's limit like a new one (same gate).
      return dto(
        await inTransaction(async (session) => {
          await assertCanHostAnother(room.hostId as Types.ObjectId, session);
          return cas(
            {
              $set: {
                status: "lobby",
                game: null,
                participants: room.participants.map((p) => ({ ...p, canvasId: null })),
                requests: [],
                round: 0,
                totalRounds: 0,
                roundEndsAt: null,
                pausedRemainingMs: null,
                startedAt: null,
                endedAt: null,
              },
            },
            session,
          );
        }),
      );
    }

    case "end":
      hostOnly();
      if (room.status === "ended") return dto(room);
      if (isGameMode(room.mode)) return dto(await endGame(room, now));
      return dto((await finishRoom(room, now)) ?? room);
  }
}

/**
 * Starts a room: creates its canvases (with their first state) and, for a relay, starts the
 * clock. One transaction: either everyone has a canvas and the room is live, or nothing
 * changed.
 */
/**
 * Lets in someone who asked after the start: the shared canvas (as an editor), or in a
 * side-by-side room a canvas of their own that everyone else can watch (and theirs too).
 */
async function admit(
  room: LeanRoom,
  userId: string,
  now: Date,
  /** Let in without a request (the right passcode): who they are. */
  direct?: { name: string; image: string | null },
): Promise<LeanRoom> {
  const who = new Types.ObjectId(userId);
  const requests = (room.requests ?? []).filter((q) => !q.userId.equals(who));
  const req = direct ?? room.requests?.find((q) => q.userId.equals(who) && q.status === "pending");
  const cas = async (
    update: { $set?: Record<string, unknown> } & Record<string, unknown>,
    session?: ClientSession,
  ) => {
    const res = await Room.findOneAndUpdate(
      { _id: room._id, rev: room.rev, ...stillOpen() },
      {
        ...update,
        $set: { ...update.$set, expiresAt: expiryFor(room.status, now) },
        $inc: { rev: 1 },
      },
      { returnDocument: "after", session },
    ).lean<LeanRoom>();
    if (!res) throw ApiError.conflict(ROOM_CHANGED);
    return res;
  };
  if (isParticipant(room, userId)) return cas({ $set: { requests } });
  if (!req) throw ApiError.notFound("They're not waiting any more");
  if (joinableReason(room)) throw ApiError.conflict("This room can't take anyone new now");
  if (room.participants.length >= ROOM_MAX_PARTICIPANTS)
    throw ApiError.conflict(`This room is full (${ROOM_MAX_PARTICIPANTS} people).`);
  const used = new Set(room.participants.map((p) => p.color));
  const color =
    PARTICIPANT_COLORS.find((c) => !used.has(c)) ??
    PARTICIPANT_COLORS[room.participants.length % PARTICIPANT_COLORS.length];
  const person = {
    userId: who,
    name: req.name || "Someone",
    image: req.image ?? null,
    color,
    joinedAt: now,
  };

  // Not started: into the waiting room, like anyone joining with the code.
  if (room.status === "lobby")
    return cas({ $push: { participants: { ...person, canvasId: null } }, $set: { requests } });

  if (room.mode === "shared") {
    const shared = room.participants[0]?.canvasId ?? null;
    return inTransaction(async (session) => {
      if (shared) await addRoomCollaborator(shared, who, "editor", room.hostId, session);
      return cas(
        {
          $push: { participants: { ...person, canvasId: shared } },
          $set: { requests },
        },
        session,
      );
    });
  }

  const spec: RoomCanvasSpec = {
    ownerId: who,
    ownerName: person.name,
    name: `${room.name} · ${person.name}`,
    roomId: room._id,
    roomMode: room.mode,
    canvasWidth: room.settings?.canvasWidth ?? DEFAULT_CANVAS.width,
    canvasHeight: room.settings?.canvasHeight ?? DEFAULT_CANVAS.height,
    backgroundColor: room.settings?.backgroundColor ?? "#ffffff",
    collaborators: room.participants.map((p) => ({ userId: p.userId, role: "viewer" as const })),
    addedBy: room.hostId,
  };
  const updated = await inTransaction(async (session) => {
    for (const p of room.participants)
      if (p.canvasId) await addRoomCollaborator(p.canvasId, who, "viewer", room.hostId, session);
    const [id] = await createRoomCanvases([spec], session);
    await seedRoomCanvases(
      [
        {
          projectId: id,
          roomId: room._id,
          by: who,
          width: spec.canvasWidth,
          height: spec.canvasHeight,
          backgroundColor: spec.backgroundColor,
          createdAt: now,
        },
      ],
      session,
    );
    return cas(
      { $push: { participants: { ...person, canvasId: id } }, $set: { requests } },
      session,
    );
  });
  return updated;
}

async function startRoom(room: LeanRoom, now: Date): Promise<LeanRoom> {
  if (room.status !== "lobby") throw ApiError.conflict("This room has already started");
  if (isGameMode(room.mode)) return startGameRoom(room, now);
  const people = room.participants;
  if (room.mode === "relay" && people.length < 2) {
    throw ApiError.conflict("A relay needs at least 2 people. Share the code first.");
  }
  const settings = {
    canvasWidth: room.settings?.canvasWidth ?? DEFAULT_CANVAS.width,
    canvasHeight: room.settings?.canvasHeight ?? DEFAULT_CANVAS.height,
    backgroundColor: room.settings?.backgroundColor ?? "#ffffff",
  };
  const others = (owner: Participant, role: "editor" | "viewer") =>
    people.filter((p) => !p.userId.equals(owner.userId)).map((p) => ({ userId: p.userId, role }));
  const spec = (owner: Participant, name: string, role: "editor" | "viewer"): RoomCanvasSpec => ({
    ownerId: owner.userId,
    ownerName: owner.name,
    name,
    roomId: room._id,
    roomMode: room.mode,
    ...settings,
    collaborators: others(owner, role),
    addedBy: room.hostId,
  });
  const host = people.find((p) => p.userId.equals(room.hostId)) ?? people[0];
  const specs: RoomCanvasSpec[] =
    room.mode === "shared"
      ? [spec(host, room.name, "editor")]
      : people.map((p) =>
          spec(
            p,
            `${room.name} · ${p.name || "Someone"}`,
            room.mode === "relay" ? "editor" : "viewer",
          ),
        );

  const roundMs = roundSecondsOf(room.settings) * 1000;
  return inTransaction(async (session) => {
    const ids = await createRoomCanvases(specs, session);
    await seedRoomCanvases(
      specs.map((s, i) => ({
        projectId: ids[i],
        roomId: room._id,
        by: s.ownerId,
        width: s.canvasWidth,
        height: s.canvasHeight,
        backgroundColor: s.backgroundColor,
        createdAt: now,
      })),
      session,
    );
    const participants = people.map((p, i) => ({
      ...p,
      canvasId: room.mode === "shared" ? ids[0] : ids[i],
    }));
    const relay = room.mode === "relay";
    const started = await Room.findOneAndUpdate(
      { _id: room._id, rev: room.rev, ...stillOpen(), status: "lobby" },
      {
        $set: {
          status: "live",
          participants,
          startedAt: now,
          round: 0,
          totalRounds: relay ? resolveRounds(room.settings?.rounds ?? 0, people.length) : 0,
          roundEndsAt: relay ? new Date(now.getTime() + roundMs) : null,
          // The room (and its code) stays usable for a week of play from the start.
          expiresAt: expiryFor("live", now),
        },
        $inc: { rev: 1 },
      },
      { session, returnDocument: "after" },
    ).lean<LeanRoom>();
    if (!started) throw ApiError.conflict("The room changed while starting. Try again.");
    return started;
  });
}

/**
 * Starts a party game. Battle: everyone gets a canvas nobody else can open until the vote.
 * Impostor: one shared canvas everyone draws on in turn. Telephone: canvases are made at each
 * drawing step. The game's secrets are picked here and stored on the room.
 */
async function startGameRoom(room: LeanRoom, now: Date): Promise<LeanRoom> {
  const people = room.participants;
  const need = MIN_PLAYERS[room.mode];
  if (people.length < need) {
    throw ApiError.conflict(
      `${MODE_LABEL[room.mode]} needs at least ${need} people. Share the code first.`,
    );
  }
  const settings = roomSettingsOf(room);
  const host = people.find((p) => p.userId.equals(room.hostId)) ?? people[0];
  const specs: RoomCanvasSpec[] =
    room.mode === "battle"
      ? people.map((p) => ({
          ownerId: p.userId,
          ownerName: p.name,
          name: `${room.name} · ${p.name || "Someone"}`,
          roomId: room._id,
          ...settings,
          collaborators: [],
          addedBy: room.hostId,
        }))
      : room.mode === "impostor"
        ? [
            {
              ownerId: host.userId,
              ownerName: host.name,
              name: room.name,
              roomId: room._id,
              ...settings,
              collaborators: people
                .filter((p) => !p.userId.equals(host.userId))
                .map((p) => ({ userId: p.userId, role: "editor" as const })),
              addedBy: room.hostId,
            },
          ]
        : [];
  return inTransaction(async (session) => {
    // Games reveal private drawings later: fail before play if sharing cannot fit.
    const owners = room.mode === "impostor" ? [host] : people;
    for (const owner of owners)
      await assertSharingAllowed(owner.userId, people.length - 1, session);
    const ids = await createCanvasesWithFirstState(specs, session, room._id, now);
    const participants = people.map((p, i) => ({
      ...p,
      canvasId: room.mode === "battle" ? ids[i] : room.mode === "impostor" ? ids[0] : null,
    }));
    const ctx = gameCtxOf({ ...room, participants })!;
    const started = await Room.findOneAndUpdate(
      { _id: room._id, rev: room.rev, ...stillOpen(), status: "lobby" },
      {
        $set: {
          status: "live",
          participants,
          startedAt: now,
          round: 0,
          totalRounds: 0,
          roundEndsAt: null,
          game: storedGame(startGame(ctx, now.getTime())),
          expiresAt: expiryFor("live", now),
        },
        $inc: { rev: 1 },
      },
      { session, returnDocument: "after" },
    ).lean<LeanRoom>();
    if (!started) throw ApiError.conflict("The room changed while starting. Try again.");
    return started;
  });
}
