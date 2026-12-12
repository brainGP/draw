/** Draw-together rooms: limits shared by the server, the client and tests. */

export const ROOM_MODES = ["shared", "side-by-side", "relay"] as const;
export type RoomMode = (typeof ROOM_MODES)[number];

export const ROOM_STATUSES = ["lobby", "live", "paused", "ended"] as const;
export type RoomStatus = (typeof ROOM_STATUSES)[number];

/** People in one room (each gets a canvas in side-by-side and relay). */
export const ROOM_MAX_PARTICIPANTS = 16;
/** Relay turn length, minutes. */
export const ROUND_MINUTES_MIN = 1;
export const ROUND_MINUTES_MAX = 15;
export const ROUND_MINUTES_DEFAULT = 5;
/** Relay rounds; 0 means "one per player" (everyone draws on every canvas once). */
export const ROUNDS_MAX = 24;
/** A room's code stops working this long after it was created. */
export const ROOM_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** Rooms one person can host at once (lobby, live or paused). */
export const MAX_OPEN_ROOMS_PER_HOST = 5;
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
};
