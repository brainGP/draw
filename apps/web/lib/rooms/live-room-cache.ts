import "server-only";
import type { LeanRoom } from "./service";

/**
 * Live slices (~11 a second per person drawing) look up the room to check who may draw.
 * This instance keeps that lookup for a moment, per user and room, so most slices skip the
 * read. Only where the answer depends on nothing but membership: started "shared" and
 * "side-by-side" rooms. Relay turns and game phases depend on the clock and on the room
 * moving forward when read (loadRoomFresh), so those rooms are always read fresh.
 *
 * Bounds: an entry lives LIVE_ROOM_CACHE_MS and goes as soon as this instance's change
 * stream sees the room change (forgetLiveRoom, from the hub). A user taken out of a room can
 * still send previews (never saved strokes: those are checked on their own route) for at
 * most that long. Never shared between users: the key is user and room.
 */
export const LIVE_ROOM_CACHE_MS = 2_000;
const MAX_ENTRIES = 5_000;

type Entry = { room: LeanRoom; until: number };
const g = globalThis as typeof globalThis & { __dtLiveRooms?: Map<string, Entry> };
const entries: Map<string, Entry> = (g.__dtLiveRooms ??= new Map());

const key = (userId: string, roomId: string) => `${roomId}:${userId}`;

export function cacheableForLive(room: LeanRoom): boolean {
  return room.status !== "lobby" && (room.mode === "shared" || room.mode === "side-by-side");
}

export function cachedLiveRoom(userId: string, roomId: string, now = Date.now()): LeanRoom | null {
  const k = key(userId, roomId);
  const e = entries.get(k);
  if (!e) return null;
  if (e.until <= now) {
    entries.delete(k);
    return null;
  }
  return e.room;
}

export function rememberLiveRoom(userId: string, roomId: string, room: LeanRoom, now = Date.now()) {
  if (!cacheableForLive(room)) return;
  const k = key(userId, roomId);
  entries.delete(k);
  if (entries.size >= MAX_ENTRIES) {
    for (const [old, e] of entries) if (e.until <= now) entries.delete(old);
    // Still full: drop the oldest (insertion order).
    while (entries.size >= MAX_ENTRIES) entries.delete(entries.keys().next().value!);
  }
  entries.set(k, { room, until: now + LIVE_ROOM_CACHE_MS });
}

/** The room changed (members, status, mode…): look it up again next time. */
export function forgetLiveRoom(roomId: string) {
  const prefix = `${roomId}:`;
  for (const k of entries.keys()) if (k.startsWith(prefix)) entries.delete(k);
}

/** Tests. */
export function clearLiveRooms() {
  entries.clear();
}
