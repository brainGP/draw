/**
 * How long a room stays open with nothing happening, per status, for the scripts (which
 * can't import the TypeScript app). `test/room-expiry-reset.test.ts` fails if these drift
 * from lib/rooms/constants.ts (`expiryFor`).
 */
const DAY = 24 * 60 * 60 * 1000;
export const ROOM_IDLE_BY_STATUS = { lobby: DAY, live: 30 * DAY, paused: 30 * DAY, ended: 7 * DAY };
/** Any other status (none today) gets what `expiryFor` gives it. */
export const ROOM_IDLE_DEFAULT = 30 * DAY;

export function roomExpiryFor(status, now) {
  return new Date(now + (ROOM_IDLE_BY_STATUS[status] ?? ROOM_IDLE_DEFAULT));
}
