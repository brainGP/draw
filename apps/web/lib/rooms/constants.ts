/** Draw-together rooms: limits shared by the server, the client and tests. */

import { FREE_LIMITS } from "@/lib/billing/plans";

export const ROOM_MODES = [
  "shared",
  "side-by-side",
  "relay",
  "battle",
  "impostor",
  "telephone",
] as const;
export type RoomMode = (typeof ROOM_MODES)[number];

/** Party games (lib/games): phases on a clock, secrets per person, no joining once started. */
export const GAME_MODES = ["battle", "impostor", "telephone"] as const;
export type GameMode = (typeof GAME_MODES)[number];
export function isGameMode(mode: string): mode is GameMode {
  return (GAME_MODES as readonly string[]).includes(mode);
}

/** Fewest people a mode can start with. */
export const MIN_PLAYERS: Record<RoomMode, number> = {
  shared: 1,
  "side-by-side": 1,
  relay: 2,
  battle: 2,
  impostor: 3,
  telephone: 3,
};

/** "lobby" is a room still waiting to start (stored in the database: don't rename). */
export const ROOM_STATUSES = ["lobby", "live", "paused", "ended"] as const;
export type RoomStatus = (typeof ROOM_STATUSES)[number];

/** People in one room (each gets a canvas in side-by-side and relay). */
export const ROOM_MAX_PARTICIPANTS = 16;
/** Relay turn length, seconds (rooms made before seconds existed keep `roundMinutes`). */
export const ROUND_SECONDS_MIN = 30;
export const ROUND_SECONDS_MAX = 900;
export const ROUND_SECONDS_DEFAULT = 300;
/** The turn lengths the steppers offer. */
export const ROUND_SECONDS_STEPS = [30, 45, 60, 90, 120, 180, 240, 300, 420, 600, 900] as const;

/** A turn length for people: "45 s", "1 min 30 s", "5 min". */
export function formatTurn(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  if (m === 0) return `${s} s`;
  return s ? `${m} min ${s} s` : `${m} min`;
}

/** A room's turn length in seconds, from `roundSeconds` or (older rooms) `roundMinutes`. */
export function roundSecondsOf(
  settings: { roundSeconds?: number | null; roundMinutes?: number | null } | null | undefined,
) {
  return settings?.roundSeconds ?? (settings?.roundMinutes ?? 5) * 60;
}

/** Relay turn length, minutes (the older setting). */
export const ROUND_MINUTES_MIN = 1;
export const ROUND_MINUTES_MAX = 15;
export const ROUND_MINUTES_DEFAULT = 5;
/** Rounds setting, all games (relay reads it as laps, below; the others as counts). */
export const ROUNDS_MAX = 24;
/**
 * Relay: a round is one lap, every canvas passing through everyone's hands once (own canvas
 * first, then each friend's turn). The setting counts laps; 0 (older rooms) means 1.
 */
export const RELAY_LAPS_MAX = 5;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
/**
 * Rooms close (the document goes, so does its code: the TTL index on `expiresAt`) after this
 * long with nothing happening. A waiting room nobody starts goes after a day; a started one a
 * month after the last change or stroke; an ended one stays a week for its gallery. Every
 * write to a room sets `expiresAt` with `expiryFor`; drawing pushes it back (at most daily).
 */
export const LOBBY_IDLE_MS = DAY;
export const ROOM_IDLE_MS = 30 * DAY;
export const ENDED_KEEP_MS = 7 * DAY;
/** Drawing in a started room pushes its close back once it is this close (one write a day). */
export const ROOM_KEEPALIVE_SLACK_MS = DAY;

/** When a room in `status` closes if nothing else happens from `now`. */
export function expiryFor(status: string, now: Date | number): Date {
  const t = typeof now === "number" ? now : now.getTime();
  return new Date(
    t + (status === "lobby" ? LOBBY_IDLE_MS : status === "ended" ? ENDED_KEEP_MS : ROOM_IDLE_MS),
  );
}
/**
 * Rooms one person can host at once (waiting, live or paused) on the Free plan. Pro allows
 * more: room creation reads the host's plan through the owner gate (lib/billing/gate.ts).
 */
export const MAX_OPEN_ROOMS_PER_HOST = FREE_LIMITS.openRooms;
/** After a relay swap, the previous artist's last changes are still accepted for this long. */
export const ROUND_GRACE_MS = 5_000;

/** Unambiguous code alphabet (no 0/O, 1/I/L): 31 symbols, 8 characters ≈ 8.5 × 10^11 codes. */
export const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const CODE_LENGTH = 8;

/** Participant colours (cursor tags, avatars): readable on white and on the dark UI. */
export const PARTICIPANT_COLORS = [
  "#e5484d",
  "#0091ff",
  "#30a46c",
  "#f76b15",
  "#8e4ec6",
  "#d6409f",
  "#12a594",
  "#ad7f58",
  "#3e63dd",
  "#e54666",
  "#46a758",
  "#ffb224",
  "#6e56cf",
  "#00a2c7",
  "#bd4b00",
  "#7c66dc",
] as const;

export const MODE_LABEL: Record<RoomMode, string> = {
  shared: "Together",
  "side-by-side": "Side by side",
  relay: "Relay game",
  battle: "Draw Battle",
  impostor: "Impostor",
  telephone: "Telephone",
};
