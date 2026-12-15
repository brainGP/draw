import { LOBBY_IDLE_MS, ROOM_IDLE_MS } from "./constants";

/**
 * Reminders about rooms that are going quiet: on your rooms list (each card) and, from the
 * daily job, by email. Rooms close on their own after a while with nothing happening
 * (`expiryFor`); these tell people before that happens. Plain functions of the room, so the
 * page and the server say the same thing.
 */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** A started room counts as quiet after this long with nothing drawn or changed. */
export const QUIET_AFTER_MS = 3 * DAY;

/** "45 min", "5 h", "3 days": how long until something, rounded the way people say it. */
export function spanLabel(ms: number): string {
  if (ms < HOUR) return `${Math.max(1, Math.round(ms / 60_000))} min`;
  if (ms < 48 * HOUR) return `${Math.round(ms / HOUR)} h`;
  return `${Math.round(ms / DAY)} days`;
}

type RoomLike = {
  status: string;
  hostId: string;
  participants: readonly unknown[];
  expiresAt: string | Date;
};

export type RoomNudge = { text: string; urgent: boolean };

/**
 * What to tell `me` about this room now, or null: friends waiting in your waiting room, a
 * waiting room about to close, a started room gone quiet. `urgent` when it closes soon.
 */
export function roomNudge(r: RoomLike, me: string | null, now: number): RoomNudge | null {
  const left = new Date(r.expiresAt).getTime() - now;
  if (left <= 0) return null;
  const closes = `closes in ${spanLabel(left)}`;
  if (r.status === "lobby") {
    const others = r.participants.length - 1;
    const urgent = left < 6 * HOUR;
    if (me === r.hostId && others > 0)
      return {
        text: `${others} ${others === 1 ? "friend is" : "friends are"} waiting · ${closes}`,
        urgent: true,
      };
    return { text: `Not started · ${closes}`, urgent };
  }
  if (r.status === "live" || r.status === "paused") {
    const quiet = ROOM_IDLE_MS - left;
    if (quiet < QUIET_AFTER_MS) return null;
    return { text: `Quiet for ${spanLabel(quiet)} · ${closes}`, urgent: left < QUIET_AFTER_MS };
  }
  return null;
}

/** How long a waiting room has been idle, and how long a started one (for the emails). */
export function idleFor(r: RoomLike, now: number): number {
  const left = new Date(r.expiresAt).getTime() - now;
  return (r.status === "lobby" ? LOBBY_IDLE_MS : ROOM_IDLE_MS) - left;
}
