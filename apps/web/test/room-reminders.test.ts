import { describe, expect, it } from "vitest";
import { expiryFor } from "@/lib/rooms/constants";
import { roomNudge, spanLabel } from "@/lib/rooms/reminders";

const H = 3_600_000;
const D = 24 * H;
const now = Date.UTC(2026, 11, 16, 12);
const room = (status: string, people: number, closesInMs: number) => ({
  status,
  hostId: "host",
  participants: Array.from({ length: people }, () => ({})),
  expiresAt: new Date(now + closesInMs),
});

describe("room close times", () => {
  it("a waiting room a day, a started one a month, an ended one a week", () => {
    expect(expiryFor("lobby", now).getTime() - now).toBe(D);
    expect(expiryFor("live", now).getTime() - now).toBe(30 * D);
    expect(expiryFor("paused", now).getTime() - now).toBe(30 * D);
    expect(expiryFor("ended", now).getTime() - now).toBe(7 * D);
  });
});

describe("what a room card says", () => {
  it("says how long until it closes, the way people say it", () => {
    expect(spanLabel(20 * 60_000)).toBe("20 min");
    expect(spanLabel(5 * H)).toBe("5 h");
    expect(spanLabel(3 * D)).toBe("3 days");
  });

  it("tells the host their friends are waiting; others only when it closes", () => {
    expect(roomNudge(room("lobby", 3, 20 * H), "host", now)).toEqual({
      text: "2 friends are waiting · closes in 20 h",
      urgent: true,
    });
    expect(roomNudge(room("lobby", 3, 20 * H), "guest", now)).toEqual({
      text: "Not started · closes in 20 h",
      urgent: false,
    });
    expect(roomNudge(room("lobby", 1, 2 * H), "host", now)?.urgent).toBe(true);
  });

  it("a started room only once it has been quiet for 3 days", () => {
    expect(roomNudge(room("live", 2, 29 * D), "host", now)).toBeNull();
    expect(roomNudge(room("live", 2, 20 * D), "host", now)).toEqual({
      text: "Quiet for 10 days · closes in 20 days",
      urgent: false,
    });
    expect(roomNudge(room("paused", 2, 2 * D), "x", now)?.urgent).toBe(true);
    expect(roomNudge(room("ended", 2, 2 * D), "x", now)).toBeNull();
    expect(roomNudge(room("lobby", 2, -1), "host", now)).toBeNull();
  });
});
