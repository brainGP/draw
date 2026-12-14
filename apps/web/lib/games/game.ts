/**
 * Party games (pure: the server runs them, the client reads the same rules for its timers,
 * and tests drive them without a database).
 *
 *   Draw Battle  word → draw (everyone on their own hidden canvas) → vote (the drawings are
 *                shown one at a time to everyone at once; all but its artist give it 1–5
 *                stars) → results (podium by average stars)
 *   Impostor     role (everyone sees the word except the impostor, who sees the category) →
 *                turns (each person in turn adds a few strokes to the shared canvas) → vote
 *                (who is it?) → guess (a caught impostor may still name the word) → results
 *   Telephone    write → draw → guess → draw → … one "book" per player passed along, each
 *                person seeing only the step before theirs → reveal (the host shows each book
 *                step by step) → results
 *
 * A phase ends when its clock runs out, or early once everyone it waits for is done. The
 * server moves phases one at a time (`nextPhase`) and applies each one's side effects
 * (canvases to create or open up) in the same write.
 */
import { ROUND_GRACE_MS, ROUNDS_MAX, type GameMode } from "@/lib/rooms/constants";
import { guessMatches, pickWord, randomIndex, randomTheme, shuffled } from "./words";

export type GameVote = { by: string; target: string; stars: number };
export type GameEntry = {
  book: number;
  step: number;
  by: string;
  text: string | null;
  canvasId: string | null;
};

export type GameState = {
  phase: string;
  phaseStartedAt: number;
  phaseEndsAt: number | null;
  step: number;
  totalSteps: number;
  word: string | null;
  category: string | null;
  impostorId: string | null;
  order: string[];
  done: string[];
  votes: GameVote[];
  entries: GameEntry[];
  guess: string | null;
  revealBook: number;
  revealStep: number;
  /**
   * Impostor: the people tied for most votes, while the tie is being settled (the "tie"
   * phase) and during a vote again between them; empty otherwise.
   */
  runoff: string[];
  /**
   * Impostor: how the tie was settled ("vote": a vote again between the tied people,
   * "draw": one more turn each, then a new vote); null while there's been no tie. Everyone
   * chooses (in `votes`, target "vote" or "draw", during the "tie" phase); the most picked
   * wins, and an even split or nobody choosing means vote again. A tie is settled once: a
   * second tie catches nobody.
   */
  tieBreak: TieBreak | null;
};

export type TieBreak = "vote" | "draw";

export type GamePlayer = { userId: string; canvasId: string | null };
export type GameCtx = {
  mode: GameMode;
  /** In join order. */
  players: GamePlayer[];
  /** The turn or drawing time from the room settings. */
  roundMs: number;
  /** The rounds setting (0: the default for the game). */
  rounds: number;
  /** Word categories to draw from (none or missing: all). */
  categories?: readonly string[];
};

/* ------------------------------------------------------------- timings */

export const BATTLE_WORD_MS = 5_000;
export const IMPOSTOR_ROLE_MS = 7_000;
export const IMPOSTOR_VOTE_MS = 60_000;
export const IMPOSTOR_GUESS_MS = 30_000;
/** Impostor: time for everyone to choose how to settle a tie. */
export const IMPOSTOR_TIE_MS = 15_000;
/** Strokes in each turn (the room's rounds setting; 0 means this). */
export const IMPOSTOR_STROKES_DEFAULT = 2;
/** Strokes a turn: as many as the host likes, up to the rooms' rounds limit. */
export const IMPOSTOR_STROKES_MAX = ROUNDS_MAX;
export const TELEPHONE_WRITE_MS = 60_000;
export const TELEPHONE_GUESS_MS = 45_000;
/** Text sent on a telephone step (a sentence or a guess). */
export const TELEPHONE_TEXT_MAX = 140;

/** Battle voting: each drawing is up for this long (less once everyone has rated it). */
export const BATTLE_RATE_MS = 20_000;

/** Battle voting in all: one turn per drawing. */
export function battleVoteMs(players: number): number {
  return BATTLE_RATE_MS * Math.max(1, players);
}

/** Default drawing/turn time per game, seconds (the room's `roundSeconds` when created). */
export const GAME_SECONDS_DEFAULT: Record<GameMode, number> = {
  battle: 180,
  impostor: 30,
  telephone: 120,
};

/* ------------------------------------------------------------- helpers */

const n = (ctx: GameCtx) => ctx.players.length;
const ids = (ctx: GameCtx) => ctx.players.map((p) => p.userId);
const indexOf = (ctx: GameCtx, userId: string) => ctx.players.findIndex((p) => p.userId === userId);

export function telephoneSteps(ctx: Pick<GameCtx, "players" | "rounds">): number {
  const players = ctx.players.length;
  return Math.max(2, ctx.rounds > 0 ? Math.min(ctx.rounds, players) : players);
}

/** One turn each, in drawing order. */
export function impostorTurns(ctx: Pick<GameCtx, "players" | "rounds">): number {
  return ctx.players.length;
}

/** How many strokes each person draws in their turn before it passes on. */
export function impostorStrokes(ctx: Pick<GameCtx, "rounds">): number {
  return Math.min(IMPOSTOR_STROKES_MAX, ctx.rounds > 0 ? ctx.rounds : IMPOSTOR_STROKES_DEFAULT);
}

/** What a telephone step asks for. */
export function stepKind(step: number): "write" | "draw" | "guess" {
  if (step === 0) return "write";
  return step % 2 === 1 ? "draw" : "guess";
}

/** Telephone: who handles book `b` at step `s` (book b starts with player b). */
export function bookHandler(ctx: GameCtx, book: number, step: number): string {
  const count = n(ctx);
  return ctx.players[(((book + step) % count) + count) % count].userId;
}

/** Telephone: which book player `userId` handles at step `s`. */
export function bookOf(ctx: GameCtx, userId: string, step: number): number {
  const count = n(ctx);
  const i = indexOf(ctx, userId);
  return (((i - step) % count) + count) % count;
}

export function entryAt(state: GameState, book: number, step: number): GameEntry | undefined {
  return state.entries.find((e) => e.book === book && e.step === step);
}

/** Impostor: whose turn it is now. */
export function turnUser(state: GameState): string | null {
  if (state.phase !== "turns" || state.order.length === 0) return null;
  return state.order[state.step % state.order.length];
}

function phaseMs(state: GameState, ctx: GameCtx, phase: string, step: number): number | null {
  switch (ctx.mode) {
    case "battle":
      return phase === "word"
        ? BATTLE_WORD_MS
        : phase === "draw"
          ? ctx.roundMs
          : phase === "vote"
            ? BATTLE_RATE_MS
            : null;
    case "impostor":
      return phase === "role"
        ? IMPOSTOR_ROLE_MS
        : phase === "turns"
          ? ctx.roundMs
          : phase === "vote"
            ? IMPOSTOR_VOTE_MS
            : phase === "guess"
              ? IMPOSTOR_GUESS_MS
              : phase === "tie"
                ? IMPOSTOR_TIE_MS
                : null;
    case "telephone": {
      if (phase === "reveal" || phase === "results") return null;
      const kind = stepKind(step);
      return kind === "draw"
        ? ctx.roundMs
        : kind === "write"
          ? TELEPHONE_WRITE_MS
          : TELEPHONE_GUESS_MS;
    }
  }
  void state;
  return null;
}

function enter(state: GameState, ctx: GameCtx, phase: string, step: number, at: number): GameState {
  const ms = phaseMs(state, ctx, phase, step);
  return {
    ...state,
    phase,
    step,
    done: [],
    phaseStartedAt: at,
    phaseEndsAt: ms === null ? null : at + ms,
  };
}

/* ------------------------------------------------------------- start */

/** The first phase of a game, with its secrets picked. */
export function startGame(ctx: GameCtx, now: number): GameState {
  const base: GameState = {
    phase: "",
    phaseStartedAt: now,
    phaseEndsAt: null,
    step: 0,
    totalSteps: 0,
    word: null,
    category: null,
    impostorId: null,
    order: [],
    done: [],
    votes: [],
    entries: [],
    guess: null,
    revealBook: 0,
    revealStep: 0,
    runoff: [],
    tieBreak: null,
  };
  switch (ctx.mode) {
    case "battle":
      return enter({ ...base, word: randomTheme(ctx.categories) }, ctx, "word", 0, now);
    case "impostor": {
      const { word, category } = pickWord(ctx.categories);
      const everyone = ids(ctx);
      const impostorId = everyone[randomIndex(everyone.length)];
      // The impostor never draws first: they get to see a stroke or two before theirs.
      let order = shuffled(everyone);
      if (order[0] === impostorId && order.length > 1) order = [...order.slice(1), order[0]];
      return enter(
        { ...base, word, category, impostorId, order, totalSteps: impostorTurns(ctx) },
        ctx,
        "role",
        0,
        now,
      );
    }
    case "telephone":
      return enter({ ...base, totalSteps: telephoneSteps(ctx) }, ctx, "write", 0, now);
  }
}

/* ------------------------------------------------------------- progress */

/** Has everyone the phase waits for finished it? (The phase may then end early.) */
export function everyoneDone(state: GameState, ctx: GameCtx): boolean {
  const players = ids(ctx);
  switch (ctx.mode) {
    case "battle":
      if (state.phase === "draw") return players.every((u) => state.done.includes(u));
      if (state.phase === "vote") {
        const up = battleShowing(state, ctx);
        if (!up) return true;
        return players
          .filter((u) => u !== up.userId)
          .every((u) => state.votes.some((v) => v.by === u && v.target === up.canvasId));
      }
      return false;
    case "impostor":
      if (state.phase === "turns") {
        const who = turnUser(state);
        return who !== null && state.done.includes(who);
      }
      if (state.phase === "vote") return players.every((u) => state.votes.some((v) => v.by === u));
      if (state.phase === "guess") return state.guess !== null;
      if (state.phase === "tie") return players.every((u) => state.votes.some((v) => v.by === u));
      return false;
    case "telephone":
      if (state.phase === "reveal" || state.phase === "results") return false;
      return players.every((u) => state.done.includes(u));
  }
}

/** Should the phase move on at `now`? */
export function phaseDue(state: GameState, ctx: GameCtx, now: number): boolean {
  if (state.phase === "results") return false;
  if (state.phaseEndsAt !== null && now >= state.phaseEndsAt) return true;
  return everyoneDone(state, ctx);
}

export type PhaseEffects = {
  /** Battle: open every canvas to everyone (voting). */
  openBattleCanvases?: boolean;
  /** Telephone: create one canvas per book for this drawing step (owner: its handler). */
  createTelephoneCanvases?: number;
  /** Telephone: let each handler see the previous step's drawing. */
  shareTelephoneStep?: number;
  /** Telephone: everyone may see every canvas (reveal). */
  openTelephoneCanvases?: boolean;
  /** The game is over: the room ends. */
  end?: boolean;
};

/**
 * The next phase after the current one, starting at `at` (the moment the current one
 * ended: its clock, or now when it ended early). Telephone canvases for a drawing step are
 * created by the caller (`createTelephoneCanvases`), which then fills `entries`.
 */
export function nextPhase(
  state: GameState,
  ctx: GameCtx,
  at: number,
): { state: GameState; effects: PhaseEffects } {
  switch (ctx.mode) {
    case "battle":
      if (state.phase === "word") return { state: enter(state, ctx, "draw", 0, at), effects: {} };
      if (state.phase === "draw") {
        const shows = battleShowOrder(ctx).length;
        if (shows === 0)
          return { state: enter(state, ctx, "results", 0, at), effects: { end: true } };
        return {
          state: enter({ ...state, totalSteps: shows }, ctx, "vote", 0, at),
          effects: { openBattleCanvases: true },
        };
      }
      if (state.phase === "vote" && state.step + 1 < battleShowOrder(ctx).length)
        return { state: enter(state, ctx, "vote", state.step + 1, at), effects: {} };
      return { state: enter(state, ctx, "results", state.step, at), effects: { end: true } };

    case "impostor":
      if (state.phase === "role") return { state: enter(state, ctx, "turns", 0, at), effects: {} };
      if (state.phase === "turns") {
        if (state.step + 1 < state.totalSteps)
          return { state: enter(state, ctx, "turns", state.step + 1, at), effects: {} };
        return { state: enter(state, ctx, "vote", state.step + 1, at), effects: {} };
      }
      if (state.phase === "vote") {
        const outcome = impostorOutcome(state, ctx);
        // The first tie: everyone chooses how to settle it (the "tie" phase).
        if (outcome.tied.length >= 2 && state.tieBreak === null)
          return {
            state: enter({ ...state, votes: [], runoff: outcome.tied }, ctx, "tie", state.step, at),
            effects: {},
          };
        if (outcome.caught)
          return { state: enter(state, ctx, "guess", state.step, at), effects: {} };
        return { state: enter(state, ctx, "results", state.step, at), effects: { end: true } };
      }
      if (state.phase === "tie") {
        const choice = tieChoice(state, ctx);
        if (choice === "draw") {
          // One more turn each, in the same order, then a new vote between everyone.
          const turns = Math.max(1, state.order.length);
          return {
            state: enter(
              {
                ...state,
                votes: [],
                runoff: [],
                tieBreak: "draw",
                totalSteps: state.totalSteps + turns,
              },
              ctx,
              "turns",
              state.totalSteps,
              at,
            ),
            effects: {},
          };
        }
        return {
          state: enter({ ...state, votes: [], tieBreak: "vote" }, ctx, "vote", state.step, at),
          effects: {},
        };
        return { state: enter(state, ctx, "results", state.step, at), effects: { end: true } };
      }
      return { state: enter(state, ctx, "results", state.step, at), effects: { end: true } };

    case "telephone": {
      if (state.phase === "reveal")
        return { state: enter(state, ctx, "results", state.step, at), effects: { end: true } };
      // Steps nobody answered keep an empty entry, so books stay in step.
      const filled = fillMissing(state, ctx);
      const next = state.step + 1;
      if (next >= state.totalSteps) {
        return {
          state: enter({ ...filled, revealBook: 0, revealStep: 0 }, ctx, "reveal", next, at),
          effects: { openTelephoneCanvases: true },
        };
      }
      const kind = stepKind(next);
      const effects: PhaseEffects = {};
      if (kind === "draw") effects.createTelephoneCanvases = next;
      if (stepKind(state.step) === "draw") effects.shareTelephoneStep = next;
      return { state: enter(filled, ctx, kind, next, at), effects };
    }
  }
}

function fillMissing(state: GameState, ctx: GameCtx): GameState {
  if (stepKind(state.step) === "draw") return state;
  const entries = [...state.entries];
  for (let b = 0; b < n(ctx); b++) {
    if (!entryAt(state, b, state.step)) {
      entries.push({
        book: b,
        step: state.step,
        by: bookHandler(ctx, b, state.step),
        text: null,
        canvasId: null,
      });
    }
  }
  return { ...state, entries };
}

/* ------------------------------------------------------------- votes */

/** Battle: the drawings in the order they're shown for rating (in join order). */
export function battleShowOrder(ctx: GameCtx): { userId: string; canvasId: string }[] {
  return ctx.players.filter((p): p is { userId: string; canvasId: string } => !!p.canvasId);
}

/** Battle: the drawing everyone is rating now (null outside the vote). */
export function battleShowing(
  state: GameState,
  ctx: GameCtx,
): { userId: string; canvasId: string } | null {
  if (state.phase !== "vote") return null;
  return battleShowOrder(ctx)[state.step] ?? null;
}

export type BattleRank = {
  userId: string;
  canvasId: string;
  average: number;
  votes: number;
  place: number;
};

/** Battle: everyone's drawing by average stars; equal averages share a place. */
export function battleRanking(state: GameState, ctx: GameCtx): BattleRank[] {
  const rows = ctx.players
    .filter((p): p is { userId: string; canvasId: string } => !!p.canvasId)
    .map((p) => {
      const got = state.votes.filter((v) => v.target === p.canvasId && v.by !== p.userId);
      const sum = got.reduce((s, v) => s + v.stars, 0);
      return {
        userId: p.userId,
        canvasId: p.canvasId,
        average: got.length ? Math.round((sum / got.length) * 100) / 100 : 0,
        votes: got.length,
        place: 0,
      };
    })
    .sort((a, b) => b.average - a.average || b.votes - a.votes);
  rows.forEach((r, i) => {
    const prev = rows[i - 1];
    r.place = prev && prev.average === r.average && prev.votes === r.votes ? prev.place : i + 1;
  });
  return rows;
}

/** Impostor, a tie: what everyone picked to settle it, and what wins (even: vote again). */
export function tieChoices(state: GameState, ctx: GameCtx): { vote: number; draw: number } {
  const players = new Set(ids(ctx));
  const out = { vote: 0, draw: 0 };
  for (const v of state.votes) {
    if (players.has(v.by) && (v.target === "vote" || v.target === "draw")) out[v.target]++;
  }
  return out;
}
export function tieChoice(state: GameState, ctx: GameCtx): TieBreak {
  const c = tieChoices(state, ctx);
  return c.draw > c.vote ? "draw" : "vote";
}

export type ImpostorOutcome = {
  accused: string | null;
  /** Everyone tied for the most votes (two or more), or empty. */
  tied: string[];
  caught: boolean;
  guessedRight: boolean;
  winner: "artists" | "impostor";
};

/**
 * Impostor: the most-accused person is out; a tie or no votes means nobody is (the first
 * tie is settled by a vote again or one more round, see nextPhase), and the impostor wins. A caught impostor still
 * wins by naming the word.
 */
export function impostorOutcome(state: GameState, ctx: GameCtx): ImpostorOutcome {
  const tally = new Map<string, number>();
  const players = new Set(ids(ctx));
  for (const v of state.votes) {
    if (players.has(v.by) && players.has(v.target))
      tally.set(v.target, (tally.get(v.target) ?? 0) + 1);
  }
  let accused: string | null = null;
  let best = 0;
  let tie = false;
  for (const [who, count] of tally) {
    if (count > best) {
      best = count;
      accused = who;
      tie = false;
    } else if (count === best) tie = true;
  }
  const tied = tie ? [...tally].filter(([, c]) => c === best).map(([who]) => who) : [];
  if (tie) accused = null;
  const caught = accused !== null && accused === state.impostorId;
  const guessedRight =
    caught && state.guess !== null && state.word !== null && guessMatches(state.guess, state.word);
  return {
    accused,
    tied,
    caught,
    guessedRight,
    winner: caught && !guessedRight ? "artists" : "impostor",
  };
}

/* ------------------------------------------------------------- permissions */

/** Battle/impostor: the canvas a player draws on (impostor: the one shared canvas). */
function playerCanvas(ctx: GameCtx, userId: string): string | null {
  return ctx.players.find((p) => p.userId === userId)?.canvasId ?? null;
}

/**
 * May `userId` change game canvas `canvasId` at `now`? Whoever may draw in a phase may still
 * for ROUND_GRACE_MS after it ends, so a stroke finished on the bell still lands.
 */
export function mayDrawInGame(
  state: GameState,
  ctx: GameCtx,
  userId: string,
  canvasId: string,
  now: number,
): boolean {
  const grace = now < state.phaseStartedAt + ROUND_GRACE_MS;
  switch (ctx.mode) {
    case "battle": {
      if (playerCanvas(ctx, userId) !== canvasId) return false;
      // Just after the bell: the first drawing's turn to be rated (not later ones).
      return state.phase === "draw" || (state.phase === "vote" && state.step === 0 && grace);
    }
    case "impostor": {
      if (!ctx.players.some((p) => p.canvasId === canvasId)) return false;
      if (state.phase === "turns" && turnUser(state) === userId) return true;
      if (!grace || state.order.length === 0) return false;
      const lastTurn =
        state.phase === "turns" && state.step > 0
          ? state.step - 1
          : state.phase === "vote"
            ? state.totalSteps - 1
            : -1;
      return lastTurn >= 0 && state.order[lastTurn % state.order.length] === userId;
    }
    case "telephone": {
      const e = state.entries.find((x) => x.canvasId === canvasId);
      if (!e || e.by !== userId) return false;
      if (state.phase === "draw" && e.step === state.step) return true;
      return grace && e.step === state.step - 1;
    }
  }
}

/**
 * May `viewer` see canvas `canvasId` now (its live strokes and changes)? Battle drawings stay
 * hidden until the vote; a telephone drawing is seen by its artist, by the next person (who
 * describes it), and by everyone at the reveal.
 */
export function canSeeCanvas(
  state: GameState,
  ctx: GameCtx,
  viewer: string,
  canvasId: string,
): boolean {
  switch (ctx.mode) {
    case "battle":
      if (state.phase === "word" || state.phase === "draw")
        return playerCanvas(ctx, viewer) === canvasId;
      return true;
    case "impostor":
      return true;
    case "telephone": {
      if (state.phase === "reveal" || state.phase === "results") return true;
      const e = state.entries.find((x) => x.canvasId === canvasId);
      if (!e) return false;
      if (e.by === viewer) return true;
      return e.step < state.step && bookHandler(ctx, e.book, e.step + 1) === viewer;
    }
  }
}

/* ------------------------------------------------------------- reveal */

/** Telephone reveal: the next step shown (then the next book; after the last, the end). */
export function revealNext(
  state: GameState,
  ctx: GameCtx,
): { state: GameState; finished: boolean } {
  let { revealBook, revealStep } = state;
  revealStep++;
  if (revealStep >= state.totalSteps) {
    revealBook++;
    revealStep = 0;
  }
  if (revealBook >= n(ctx)) return { state, finished: true };
  return { state: { ...state, revealBook, revealStep }, finished: false };
}
