import { describe, expect, it } from "vitest";
import {
  codeInputComplete,
  formatCodeInput,
  formatRoomCode,
  generateRoomCode,
  normalizeRoomCode,
} from "@/lib/rooms/codes";
import { CODE_ALPHABET, ROUND_GRACE_MS } from "@/lib/rooms/constants";
import {
  advance,
  artistIndexFor,
  assignedCanvas,
  canvasIndexFor,
  mayDrawOnRelayCanvas,
  resolveRounds,
  type ScheduleRoom,
} from "@/lib/rooms/schedule";

describe("room codes", () => {
  it("uses only unambiguous characters", () => {
    for (const bad of "01OIL") expect(CODE_ALPHABET).not.toContain(bad);
    for (let i = 0; i < 200; i++) {
      const c = generateRoomCode();
      expect(c).toHaveLength(8);
      for (const ch of c) expect(CODE_ALPHABET).toContain(ch);
    }
  });

  it("reads what people type or paste", () => {
    expect(normalizeRoomCode("k7mq-2xdp")).toBe("K7MQ2XDP");
    expect(normalizeRoomCode(" K7MQ 2XDP ")).toBe("K7MQ2XDP");
    expect(normalizeRoomCode("https://example.com/room/K7MQ-2XDP")).toBe("K7MQ2XDP");
    expect(normalizeRoomCode("K7MQ2XD")).toBeNull();
    expect(normalizeRoomCode("K7MQ2XD0")).toBeNull();
    expect(formatRoomCode("K7MQ2XDP")).toBe("K7MQ-2XDP");
  });
});

describe("relay schedule", () => {
  it("everyone draws on every canvas exactly once in N rounds, starting with their own", () => {
    const n = 5;
    for (let i = 0; i < n; i++) {
      expect(canvasIndexFor(i, 0, n)).toBe(i);
      const seen = new Set<number>();
      for (let r = 0; r < n; r++) seen.add(canvasIndexFor(i, r, n));
      expect(seen.size).toBe(n);
    }
    // One artist per canvas per round, and the two mappings agree.
    for (let r = 0; r < n; r++) {
      const canvases = new Set<number>();
      for (let i = 0; i < n; i++) {
        const j = canvasIndexFor(i, r, n);
        canvases.add(j);
        expect(artistIndexFor(j, r, n)).toBe(i);
      }
      expect(canvases.size).toBe(n);
    }
    // A round is a lap: own canvas, then every friend's (1 round with 2 players = 2 turns).
    expect(resolveRounds(1, 2)).toBe(2);
    expect(resolveRounds(1, 5)).toBe(5);
    expect(resolveRounds(3, 5)).toBe(15);
    expect(resolveRounds(0, 5)).toBe(5); // older rooms: 0 meant "once round everyone"
    expect(resolveRounds(99, 2)).toBe(10); // at most 5 laps
    expect(resolveRounds(1, 0)).toBe(1);
  });

  it("advances past rounds that ran out and ends after the last", () => {
    const base = { round: 0, totalRounds: 3, roundMs: 60_000, roundEndsAt: 1_000_000 };
    expect(advance(base, 999_999).changed).toBe(false);
    expect(advance(base, 1_000_000)).toMatchObject({ round: 1, roundEndsAt: 1_060_000 });
    expect(advance(base, 1_070_000)).toMatchObject({ round: 2, roundEndsAt: 1_120_000 });
    expect(advance(base, 1_200_000)).toMatchObject({ ended: true });
    expect(advance({ ...base, roundEndsAt: null }, 5e9).changed).toBe(false);
  });

  it("allows the current artist, and the previous one briefly after a swap", () => {
    const room: ScheduleRoom = {
      mode: "relay",
      status: "live",
      participants: [
        { userId: "a", canvasId: "A" },
        { userId: "b", canvasId: "B" },
        { userId: "c", canvasId: "C" },
      ],
      round: 1,
      totalRounds: 3,
      roundMs: 60_000,
      roundEndsAt: 2_000_000,
    };
    const started = 2_000_000 - 60_000;
    expect(assignedCanvas(room, "a")).toBe("B");
    expect(mayDrawOnRelayCanvas(room, "c", "A", started + 30_000)).toBe(true);
    expect(mayDrawOnRelayCanvas(room, "a", "A", started + ROUND_GRACE_MS - 1)).toBe(true);
    expect(mayDrawOnRelayCanvas(room, "a", "A", started + ROUND_GRACE_MS)).toBe(false);
    expect(mayDrawOnRelayCanvas(room, "b", "A", started)).toBe(false);
    expect(mayDrawOnRelayCanvas({ ...room, status: "paused" }, "c", "A", started)).toBe(false);
    expect(mayDrawOnRelayCanvas(room, "c", "nope", started)).toBe(false);
  });
});

describe("the code box while typing", () => {
  it("upper-cases, keeps letters and digits, adds the dash after 4, stops at 8", () => {
    expect(formatCodeInput("k7m")).toBe("K7M");
    expect(formatCodeInput("k7mq")).toBe("K7MQ");
    expect(formatCodeInput("k7mq2")).toBe("K7MQ-2");
    expect(formatCodeInput("K7MQ-2XDP")).toBe("K7MQ-2XDP");
    expect(formatCodeInput("k7 mq_2x.dp")).toBe("K7MQ-2XDP");
    expect(formatCodeInput("K7MQ2XDPZZZ")).toBe("K7MQ-2XDP");
    expect(formatCodeInput("K7MQ-")).toBe("K7MQ"); // backspacing over the dash
    expect(formatCodeInput("https://draw.example/room/K7MQ2XDP")).toBe("K7MQ-2XDP");
  });
  it("turns Join on only at 8 characters", () => {
    expect(codeInputComplete("K7MQ-2XD")).toBe(false);
    expect(codeInputComplete("K7MQ-2XDP")).toBe(true);
    expect(codeInputComplete("")).toBe(false);
  });
});
