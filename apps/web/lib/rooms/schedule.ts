/**
 * Relay game schedule (pure; shared by the server's write checks and the client's timer).
 *
 * Participants are in join order 0…N-1 and canvas j belongs to participant j. In round r
 * (0-based) participant i draws on canvas (i + r) mod N, so with N turns everyone draws on
 * every canvas exactly once, starting with their own. The room's `round` counts turns; the
 * host's "Rounds" setting counts laps of N turns (see resolveRounds).
 */
import { RELAY_LAPS_MAX, ROUND_GRACE_MS } from "./constants";

export type ScheduleRoom = {
  mode: string;
  status: string;
  participants: { userId: string; canvasId: string | null }[];
  round: number;
  totalRounds: number;
  roundMs: number;
  roundEndsAt: number | null; // epoch ms
};

/** Which canvas (participant index) participant `i` draws on in round `r`. */
export function canvasIndexFor(i: number, r: number, n: number): number {
  return (((i + r) % n) + n) % n;
}

/** Which participant draws on canvas `j` in round `r`. */
export function artistIndexFor(j: number, r: number, n: number): number {
  return (((j - r) % n) + n) % n;
}

/** Relay laps for a rounds setting: 1 to RELAY_LAPS_MAX (0, from older rooms, is 1). */
export function relayLaps(setting: number): number {
  return Math.min(RELAY_LAPS_MAX, Math.max(1, Math.floor(setting) || 1));
}

/**
 * Turns in a relay: each round (lap) is one turn per player, so every canvas goes round
 * everyone. `round`/`totalRounds` on the room count these turns.
 */
export function resolveRounds(setting: number, players: number): number {
  return relayLaps(setting) * Math.max(1, players);
}

/**
 * Where a live relay should be at `now`: rounds that ran out while nobody was asking are
 * skipped over, and the game is over after the last round.
 */
export function advance(
  room: Pick<ScheduleRoom, "round" | "totalRounds" | "roundMs" | "roundEndsAt">,
  now: number,
): { round: number; roundEndsAt: number | null; ended: boolean; changed: boolean } {
  const { round, totalRounds, roundMs, roundEndsAt } = room;
  if (roundEndsAt === null || now < roundEndsAt) {
    return { round, roundEndsAt, ended: false, changed: false };
  }
  const skipped = 1 + Math.floor((now - roundEndsAt) / roundMs);
  const next = round + skipped;
  if (next >= totalRounds)
    return { round: totalRounds - 1, roundEndsAt: null, ended: true, changed: true };
  return { round: next, roundEndsAt: roundEndsAt + skipped * roundMs, ended: false, changed: true };
}

/** The canvas id `userId` is drawing on this round, or null (not playing, paused, over). */
export function assignedCanvas(room: ScheduleRoom, userId: string): string | null {
  if (room.mode !== "relay" || room.status !== "live") return null;
  const n = room.participants.length;
  const i = room.participants.findIndex((p) => p.userId === userId);
  if (i < 0 || n === 0) return null;
  return room.participants[canvasIndexFor(i, room.round, n)].canvasId;
}

/**
 * May `userId` change relay canvas `canvasId` at `now`? The current artist may; the previous
 * round's artist may for ROUND_GRACE_MS after the swap, so a stroke finished on the bell still
 * lands. Nobody may while the game is paused or over.
 */
export function mayDrawOnRelayCanvas(
  room: ScheduleRoom,
  userId: string,
  canvasId: string,
  now: number,
): boolean {
  if (room.status !== "live") return false;
  const n = room.participants.length;
  const j = room.participants.findIndex((p) => p.canvasId === canvasId);
  if (j < 0) return false;
  if (room.participants[artistIndexFor(j, room.round, n)].userId === userId) return true;
  if (room.round === 0 || room.roundEndsAt === null) return false;
  const roundStarted = room.roundEndsAt - room.roundMs;
  return (
    now < roundStarted + ROUND_GRACE_MS &&
    room.participants[artistIndexFor(j, room.round - 1, n)].userId === userId
  );
}
