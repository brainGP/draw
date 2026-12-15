import { beforeEach, describe, expect, it } from "vitest";
import {
  cacheableForLive,
  cachedLiveRoom,
  clearLiveRooms,
  forgetLiveRoom,
  LIVE_ROOM_CACHE_MS,
  rememberLiveRoom,
} from "@/lib/rooms/live-room-cache";
import type { LeanRoom } from "@/lib/rooms/service";

const ROOM = "a".repeat(24);
const OTHER = "b".repeat(24);
const room = (mode: string, status = "live") =>
  ({ _id: ROOM, mode, status }) as unknown as LeanRoom;

describe("live permission cache", () => {
  beforeEach(() => clearLiveRooms());

  it("keeps only started shared and side-by-side rooms (clock-free permissions)", () => {
    expect(cacheableForLive(room("shared"))).toBe(true);
    expect(cacheableForLive(room("side-by-side", "ended"))).toBe(true);
    expect(cacheableForLive(room("shared", "lobby"))).toBe(false);
    for (const m of ["relay", "battle", "impostor", "telephone"]) {
      expect(cacheableForLive(room(m))).toBe(false);
      rememberLiveRoom("u1", ROOM, room(m));
      expect(cachedLiveRoom("u1", ROOM)).toBeNull();
    }
  });

  it("expires after LIVE_ROOM_CACHE_MS", () => {
    rememberLiveRoom("u1", ROOM, room("shared"), 1_000);
    expect(cachedLiveRoom("u1", ROOM, 1_000 + LIVE_ROOM_CACHE_MS - 1)).not.toBeNull();
    expect(cachedLiveRoom("u1", ROOM, 1_000 + LIVE_ROOM_CACHE_MS)).toBeNull();
  });

  it("is per user and per room", () => {
    rememberLiveRoom("u1", ROOM, room("shared"));
    expect(cachedLiveRoom("u2", ROOM)).toBeNull();
    expect(cachedLiveRoom("u1", OTHER)).toBeNull();
    forgetLiveRoom(OTHER);
    expect(cachedLiveRoom("u1", ROOM)).not.toBeNull();
    forgetLiveRoom(ROOM);
    expect(cachedLiveRoom("u1", ROOM)).toBeNull();
  });

  it("stays bounded", () => {
    for (let i = 0; i < 6_000; i++) rememberLiveRoom(`u${i}`, ROOM, room("shared"));
    expect(cachedLiveRoom("u0", ROOM)).toBeNull(); // the oldest went
    expect(cachedLiveRoom("u5999", ROOM)).not.toBeNull();
  });
});
