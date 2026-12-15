import { describe, expect, it } from "vitest";
import { relayPosition } from "@/components/rooms/room-view";

/** The relay clock's words for a room: turns per lap, laps ("rounds") when there are several. */
const at = (round: number, totalRounds: number, people: number) =>
  relayPosition({
    round,
    totalRounds,
    participants: Array.from({ length: people }, () => ({})) as never,
  });

describe("relay clock words", () => {
  it("one round of two people is two turns, no round number", () => {
    expect(at(0, 2, 2)).toEqual({ short: "Turn 1/2", label: "Turn 1 of 2" });
    expect(at(1, 2, 2).short).toBe("Turn 2/2");
  });
  it("two rounds of three people: turns restart in the second round", () => {
    expect(at(0, 6, 3).short).toBe("Round 1/2 · Turn 1/3");
    expect(at(2, 6, 3).short).toBe("Round 1/2 · Turn 3/3");
    expect(at(3, 6, 3)).toEqual({
      short: "Round 2/2 · Turn 1/3",
      label: "Round 2 of 2, turn 1 of 3",
    });
    expect(at(5, 6, 3).short).toBe("Round 2/2 · Turn 3/3");
  });
});
