/**
 * What one person may see of a party game. Everything that leaves the server about a game
 * goes through here, per viewer: the impostor never receives the word, telephone players
 * receive only the step before theirs, and votes stay private until the results.
 */
import type { GameDTO } from "@/lib/rooms/schemas";
import {
  battleRanking,
  battleShowing,
  bookOf,
  entryAt,
  impostorOutcome,
  impostorStrokes,
  stepKind,
  turnUser,
  type GameCtx,
  type GameState,
} from "./game";

export function gameView(state: GameState, ctx: GameCtx, viewer: string): GameDTO {
  const over = state.phase === "results";
  const isImpostor = ctx.mode === "impostor" && state.impostorId === viewer;
  const view: GameDTO = {
    phase: state.phase,
    phaseEndsAt: state.phaseEndsAt === null ? null : new Date(state.phaseEndsAt).toISOString(),
    step: state.step,
    totalSteps: state.totalSteps,
    done: [...state.done],
    word: null,
    category: null,
    role: null,
    turnUserId: null,
    order: [],
    strokesPerTurn: ctx.mode === "impostor" ? impostorStrokes(ctx) : 1,
    runoff: ctx.mode === "impostor" ? [...state.runoff] : [],
    tieBreak: ctx.mode === "impostor" ? state.tieBreak : null,
    tieVotes:
      ctx.mode === "impostor" && state.phase === "tie"
        ? state.votes.flatMap((v) =>
            v.target === "vote" || v.target === "draw" ? [{ by: v.by, choice: v.target }] : [],
          )
        : [],
    myVotes: state.votes
      .filter((v) => v.by === viewer)
      .map((v) => ({ target: v.target, stars: v.stars })),
    task: null,
    books: [],
    revealBook: state.revealBook,
    revealStep: state.revealStep,
    results: null,
  };

  if (ctx.mode === "battle") {
    view.word = state.word;
    const up = battleShowing(state, ctx);
    if (up) {
      // The drawing on screen, and who has rated it so far (not what they gave).
      view.turnUserId = up.userId;
      view.done = [
        ...new Set(state.votes.filter((v) => v.target === up.canvasId).map((v) => v.by)),
      ];
    }
    if (over) {
      view.results = {
        ranking: battleRanking(state, ctx),
        impostorId: null,
        word: state.word,
        accused: null,
        caught: false,
        guess: null,
        guessedRight: false,
        winner: null,
        accusations: [],
      };
    }
  }

  if (ctx.mode === "impostor") {
    view.role = ctx.players.some((p) => p.userId === viewer)
      ? isImpostor
        ? "impostor"
        : "artist"
      : null;
    view.category = state.category;
    view.word = isImpostor && !over ? null : state.word;
    view.turnUserId = turnUser(state);
    view.order = [...state.order];
    // While voting: who has voted (never for whom, until the results).
    if (state.phase === "vote" || state.phase === "tie")
      view.done = [...new Set(state.votes.map((v) => v.by))];
    if (state.phase === "guess" || over) {
      // Who was accused is public once the vote is in (the guess phase is the reveal).
      const o = impostorOutcome(state, ctx);
      view.results = {
        ranking: [],
        impostorId: state.phase === "guess" ? o.accused : state.impostorId,
        word: over ? state.word : null,
        accused: o.accused,
        caught: o.caught,
        guess: over ? state.guess : null,
        guessedRight: over ? o.guessedRight : false,
        winner: over ? o.winner : null,
        accusations: over ? state.votes.map((v) => ({ by: v.by, target: v.target })) : [],
      };
    }
  }

  if (ctx.mode === "telephone") {
    const playing = ctx.players.some((p) => p.userId === viewer);
    if (playing && state.phase !== "reveal" && !over && state.step < state.totalSteps) {
      const book = bookOf(ctx, viewer, state.step);
      const kind = stepKind(state.step);
      const prev = state.step > 0 ? entryAt(state, book, state.step - 1) : undefined;
      const mine = entryAt(state, book, state.step);
      view.task = {
        kind,
        book,
        prompt: kind === "draw" ? (prev?.text ?? null) : null,
        promptCanvasId: kind === "guess" ? (prev?.canvasId ?? null) : null,
        canvasId: kind === "draw" ? (mine?.canvasId ?? null) : null,
        text: kind === "draw" ? null : (mine?.text ?? null),
      };
    }
    if (state.phase === "reveal" || over) {
      for (let b = 0; b < ctx.players.length; b++) {
        if (!over && b > state.revealBook) break;
        const entries = state.entries
          .filter(
            (e) => e.book === b && (over || b < state.revealBook || e.step <= state.revealStep),
          )
          .sort((x, y) => x.step - y.step)
          .map((e) => ({ step: e.step, by: e.by, text: e.text, canvasId: e.canvasId }));
        view.books.push({ book: b, starter: ctx.players[b].userId, entries });
      }
    }
  }
  return view;
}
