/**
 * The game as stored on the room document (dates, ObjectIds) ↔ the plain `GameState` the
 * rules work on.
 */
import { isGameMode, roundSecondsOf } from "@/lib/rooms/constants";
import type { GameCtx, GameState } from "./game";

type IdLike = { toString(): string };
export type StoredGame = {
  phase: string;
  phaseStartedAt: Date;
  phaseEndsAt: Date | null;
  step: number;
  totalSteps: number;
  word: string | null;
  category: string | null;
  impostorId: string | null;
  order: string[];
  done: string[];
  votes: { by: string; target: string; stars: number }[];
  entries: {
    book: number;
    step: number;
    by: string;
    text: string | null;
    canvasId: string | null;
  }[];
  guess: string | null;
  revealBook: number;
  revealStep: number;
  runoff: string[];
  tieBreak: string | null;
};

type RoomLike = {
  mode: string;
  participants: { userId: IdLike; canvasId?: IdLike | null }[];
  settings?: {
    roundSeconds?: number | null;
    roundMinutes?: number | null;
    rounds?: number | null;
    categories?: string[] | null;
  } | null;
  game?: Partial<StoredGame> | null;
};

export function gameCtxOf(room: RoomLike): GameCtx | null {
  if (!isGameMode(room.mode)) return null;
  return {
    mode: room.mode,
    players: room.participants.map((p) => ({
      userId: p.userId.toString(),
      canvasId: p.canvasId ? p.canvasId.toString() : null,
    })),
    roundMs: roundSecondsOf(room.settings) * 1000,
    rounds: room.settings?.rounds ?? 0,
    categories: [...(room.settings?.categories ?? [])],
  };
}

export function gameStateOf(room: RoomLike): GameState | null {
  const g = room.game;
  if (!g || !g.phase) return null;
  return {
    phase: g.phase,
    phaseStartedAt: g.phaseStartedAt ? new Date(g.phaseStartedAt).getTime() : 0,
    phaseEndsAt: g.phaseEndsAt ? new Date(g.phaseEndsAt).getTime() : null,
    step: g.step ?? 0,
    totalSteps: g.totalSteps ?? 0,
    word: g.word ?? null,
    category: g.category ?? null,
    impostorId: g.impostorId ?? null,
    order: [...(g.order ?? [])],
    done: [...(g.done ?? [])],
    votes: (g.votes ?? []).map((v) => ({ by: v.by, target: v.target, stars: v.stars ?? 0 })),
    entries: (g.entries ?? []).map((e) => ({
      book: e.book,
      step: e.step,
      by: e.by,
      text: e.text ?? null,
      canvasId: e.canvasId ?? null,
    })),
    guess: g.guess ?? null,
    revealBook: g.revealBook ?? 0,
    revealStep: g.revealStep ?? 0,
    runoff: [...(g.runoff ?? [])],
    tieBreak: g.tieBreak === "vote" || g.tieBreak === "draw" ? g.tieBreak : null,
  };
}

export function storedGame(s: GameState): StoredGame {
  return {
    ...s,
    phaseStartedAt: new Date(s.phaseStartedAt),
    phaseEndsAt: s.phaseEndsAt === null ? null : new Date(s.phaseEndsAt),
  };
}
