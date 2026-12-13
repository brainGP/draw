import { describe, expect, it } from "vitest";
import {
  battleOutcome,
  chainVerdict,
  impostorTone,
  ordinal,
  sharedPlaces,
  voteTally,
} from "@/lib/games/outcome";

const r = (userId: string, place: number) => ({ userId, place, average: 5 - place, votes: 3 });

describe("results outcomes", () => {
  it("battle: 1st alone wins, shared 1st ties, the rest lose", () => {
    const ranking = [r("a", 1), r("b", 2), r("c", 2), r("d", 4)];
    expect(battleOutcome(ranking, "a")).toMatchObject({ tone: "win", place: 1, of: 4 });
    expect(battleOutcome(ranking, "b")).toMatchObject({ tone: "lose", place: 2, tiedWith: ["c"] });
    expect(battleOutcome(ranking, "d")?.tone).toBe("lose");
    expect(battleOutcome([r("a", 1), r("b", 1)], "b")).toMatchObject({
      tone: "tie",
      tiedWith: ["a"],
    });
    expect(battleOutcome(ranking, "zz")).toBeNull();
    expect([...sharedPlaces(ranking)]).toEqual([2]);
  });

  it("ordinals", () => {
    expect([1, 2, 3, 4, 11, 12, 13, 16, 21, 22].map(ordinal)).toEqual([
      "1st",
      "2nd",
      "3rd",
      "4th",
      "11th",
      "12th",
      "13th",
      "16th",
      "21st",
      "22nd",
    ]);
  });

  it("impostor: tally, ties, and your side", () => {
    const t = voteTally([
      { by: "a", target: "x" },
      { by: "b", target: "y" },
      { by: "c", target: "x" },
      { by: "d", target: "y" },
      { by: "e", target: "z" },
    ]);
    expect(t.rows.map((x) => [x.target, x.voters.length, x.top])).toEqual([
      ["x", 2, true],
      ["y", 2, true],
      ["z", 1, false],
    ]);
    expect(t.tied).toBe(true);
    expect(voteTally([{ by: "a", target: "x" }]).tied).toBe(false);
    expect(voteTally([])).toEqual({ rows: [], tied: false });
    expect(impostorTone("artists", "artist")).toBe("win");
    expect(impostorTone("artists", "impostor")).toBe("lose");
    expect(impostorTone("impostor", "impostor")).toBe("win");
    expect(impostorTone(null, "artist")).toBeNull();
  });

  it("telephone: did the sentence survive the chain", () => {
    expect(chainVerdict("A cat riding a skateboard", "a cat riding a skateboard!")).toBe("match");
    expect(chainVerdict("A cat riding a skateboard", "cats riding skateboards")).toBe("match");
    expect(chainVerdict("A cat riding a skateboard", "a dog on a skateboard")).toBe("close");
    expect(chainVerdict("A cat riding a skateboard", "a banana in space")).toBe("lost");
    expect(chainVerdict("A cat riding a skateboard", "")).toBe("lost");
    expect(chainVerdict("", "anything")).toBeNull();
    expect(chainVerdict("A cat", null)).toBeNull();
  });
});
