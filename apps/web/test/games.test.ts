import { describe, expect, it } from "vitest";
import {
  battleRanking,
  battleShowing,
  BATTLE_RATE_MS,
  bookHandler,
  bookOf,
  canSeeCanvas,
  everyoneDone,
  impostorOutcome,
  tieChoice,
  impostorStrokes,
  mayDrawInGame,
  nextPhase,
  phaseDue,
  revealNext,
  startGame,
  stepKind,
  turnUser,
  type GameCtx,
  type GameState,
} from "@/lib/games/game";
import { gameView } from "@/lib/games/view";
import { guessMatches } from "@/lib/games/words";

const T0 = 1_000_000;
const players = (k: number, canvases = true) =>
  Array.from({ length: k }, (_, i) => ({
    userId: `u${i}`,
    canvasId: canvases ? `c${i}` : null,
  }));
const ctxOf = (mode: GameCtx["mode"], k: number, extra: Partial<GameCtx> = {}): GameCtx => ({
  mode,
  players:
    mode === "impostor"
      ? players(k).map((p) => ({ ...p, canvasId: "shared" }))
      : players(k, mode === "battle"),
  roundMs: 60_000,
  rounds: 0,
  ...extra,
});
/** Moves phases until `phase` (each when its clock runs out). */
function runTo(state: GameState, ctx: GameCtx, phase: string): GameState {
  let s = state;
  for (let i = 0; i < 100 && s.phase !== phase; i++)
    s = nextPhase(s, ctx, s.phaseEndsAt ?? T0).state;
  expect(s.phase).toBe(phase);
  return s;
}

describe("Draw Battle", () => {
  const ctx = ctxOf("battle", 3);

  it("goes word → draw → vote → results, and ends", () => {
    const s0 = startGame(ctx, T0);
    expect(s0.phase).toBe("word");
    expect(s0.word).toBeTruthy();
    const draw = nextPhase(s0, ctx, s0.phaseEndsAt!).state;
    expect(draw.phase).toBe("draw");
    expect(draw.phaseEndsAt! - draw.phaseStartedAt).toBe(60_000);
    const vote = nextPhase(draw, ctx, draw.phaseEndsAt!);
    expect(vote.state.phase).toBe("vote");
    expect(vote.effects.openBattleCanvases).toBe(true);
    // One drawing at a time, for everyone: 3 drawings, 3 rating turns.
    expect(vote.state.totalSteps).toBe(3);
    let s = vote.state;
    for (let i = 0; i < 3; i++) {
      expect([s.phase, s.step]).toEqual(["vote", i]);
      expect(battleShowing(s, ctx)).toEqual({ userId: `u${i}`, canvasId: `c${i}` });
      expect(gameView(s, ctx, "u1").turnUserId).toBe(`u${i}`);
      expect(s.phaseEndsAt! - s.phaseStartedAt).toBe(BATTLE_RATE_MS);
      const next = nextPhase(s, ctx, s.phaseEndsAt!);
      if (i < 2) expect(next.effects.end).toBeUndefined();
      s = next.state;
    }
    expect(s.phase).toBe("results");
  });

  it("moves to the next drawing once all but its artist rated it", () => {
    const vote = runTo(startGame(ctx, T0), ctx, "vote");
    const at = vote.phaseStartedAt + 1;
    // c0 is u0's: u0 isn't waited for, and a rating of another drawing doesn't count.
    const some: GameState = {
      ...vote,
      votes: [
        { by: "u1", target: "c0", stars: 4 },
        { by: "u2", target: "c1", stars: 2 },
      ],
    };
    expect(phaseDue(some, ctx, at)).toBe(false);
    expect(gameView(some, ctx, "u0").done).toEqual(["u1"]);
    const all = { ...some, votes: [...some.votes, { by: "u2", target: "c0", stars: 3 }] };
    expect(phaseDue(all, ctx, at)).toBe(true);
    // Drawing after the bell only while the first drawing is up.
    const second = nextPhase(all, ctx, at).state;
    expect(mayDrawInGame(second, ctx, "u0", "c0", second.phaseStartedAt + 1)).toBe(false);
  });

  it("ends drawing early once everyone pressed Done", () => {
    const draw = runTo(startGame(ctx, T0), ctx, "draw");
    expect(phaseDue(draw, ctx, draw.phaseStartedAt + 1)).toBe(false);
    expect(phaseDue({ ...draw, done: ["u0", "u1", "u2"] }, ctx, draw.phaseStartedAt + 1)).toBe(
      true,
    );
  });

  it("only lets you draw on your own canvas, while drawing (and just after the bell)", () => {
    const draw = runTo(startGame(ctx, T0), ctx, "draw");
    expect(mayDrawInGame(draw, ctx, "u0", "c0", draw.phaseStartedAt + 10)).toBe(true);
    expect(mayDrawInGame(draw, ctx, "u0", "c1", draw.phaseStartedAt + 10)).toBe(false);
    const vote = nextPhase(draw, ctx, draw.phaseEndsAt!).state;
    expect(mayDrawInGame(vote, ctx, "u0", "c0", vote.phaseStartedAt + 1_000)).toBe(true);
    expect(mayDrawInGame(vote, ctx, "u0", "c0", vote.phaseStartedAt + 6_000)).toBe(false);
  });

  it("hides other drawings until the vote", () => {
    const draw = runTo(startGame(ctx, T0), ctx, "draw");
    expect(canSeeCanvas(draw, ctx, "u0", "c0")).toBe(true);
    expect(canSeeCanvas(draw, ctx, "u0", "c1")).toBe(false);
    const vote = nextPhase(draw, ctx, draw.phaseEndsAt!).state;
    expect(canSeeCanvas(vote, ctx, "u0", "c1")).toBe(true);
  });

  it("ranks by average stars (own votes ignored), ties share a place, votes stay private", () => {
    const vote = runTo(startGame(ctx, T0), ctx, "vote");
    const voted: GameState = {
      ...vote,
      votes: [
        { by: "u0", target: "c1", stars: 5 },
        { by: "u0", target: "c2", stars: 3 },
        { by: "u1", target: "c0", stars: 4 },
        { by: "u1", target: "c2", stars: 5 },
        { by: "u2", target: "c0", stars: 4 },
        { by: "u2", target: "c1", stars: 3 },
        { by: "u2", target: "c2", stars: 5 }, // own drawing: doesn't count
      ],
    };
    expect(everyoneDone(voted, ctx)).toBe(true); // c0, the one up, has all its ratings
    const r = battleRanking(voted, ctx);
    expect(r.map((x) => [x.userId, x.average, x.place])).toEqual([
      ["u0", 4, 1],
      ["u1", 4, 1],
      ["u2", 4, 1],
    ]);
    expect(gameView(voted, ctx, "u1").myVotes).toEqual([
      { target: "c0", stars: 4 },
      { target: "c2", stars: 5 },
    ]);
    expect(gameView(voted, ctx, "u1").results).toBeNull();
    const done = nextPhase({ ...voted, step: voted.totalSteps - 1 }, ctx, T0).state;
    expect(gameView(done, ctx, "u1").results?.ranking).toHaveLength(3);
  });
});

describe("Impostor", () => {
  const ctx = ctxOf("impostor", 4);

  it("hides the word from the impostor only, and never lets them draw first", () => {
    for (let i = 0; i < 30; i++) {
      const s = startGame(ctx, T0);
      expect(s.order[0]).not.toBe(s.impostorId);
      for (const p of ctx.players) {
        const v = gameView(s, ctx, p.userId);
        if (p.userId === s.impostorId) {
          expect(v.word).toBeNull();
          expect(v.role).toBe("impostor");
          expect(v.category).toBeTruthy();
        } else {
          expect(v.word).toBe(s.word);
          expect(v.role).toBe("artist");
        }
        expect(JSON.stringify(v)).not.toContain(`"impostorId":"${s.impostorId}"`);
      }
    }
  });

  it("gives each person one turn (of a few strokes), then a vote", () => {
    const s0 = startGame(ctx, T0);
    expect(s0.totalSteps).toBe(4);
    expect(impostorStrokes(ctx)).toBe(2);
    expect(impostorStrokes({ rounds: 3 })).toBe(3);
    let s = nextPhase(s0, ctx, s0.phaseEndsAt!).state;
    const seen: string[] = [];
    while (s.phase === "turns") {
      const who = turnUser(s)!;
      seen.push(who);
      expect(mayDrawInGame(s, ctx, who, "shared", s.phaseStartedAt + 1)).toBe(true);
      const other = ctx.players.find((p) => p.userId !== who)!.userId;
      // Others can't, except the previous artist for a moment after their turn.
      if (s.step === 0)
        expect(mayDrawInGame(s, ctx, other, "shared", s.phaseStartedAt + 1)).toBe(false);
      expect(phaseDue({ ...s, done: [who] }, ctx, s.phaseStartedAt + 1)).toBe(true);
      s = nextPhase(s, ctx, s.phaseStartedAt + 1).state;
    }
    expect(seen).toEqual(s0.order);
    expect(s.phase).toBe("vote");
  });

  it("a caught impostor may guess; a tie is voted on again, and a second tie lets them win", () => {
    const vote = runTo(startGame(ctx, T0), ctx, "vote");
    const imp = vote.impostorId!;
    const others = ctx.players.map((p) => p.userId).filter((u) => u !== imp);
    const caught: GameState = {
      ...vote,
      votes: others.map((u) => ({ by: u, target: imp, stars: 0 })),
    };
    expect(impostorOutcome(caught, ctx)).toMatchObject({
      accused: imp,
      caught: true,
      winner: "artists",
    });
    const guess = nextPhase(caught, ctx, T0).state;
    expect(guess.phase).toBe("guess");
    expect(gameView(guess, ctx, others[0]).results?.accused).toBe(imp);
    const right = { ...guess, guess: ` ${guess.word!.toUpperCase()}! ` };
    expect(impostorOutcome(right, ctx).winner).toBe("impostor");
    const wrong = { ...guess, guess: "definitely not it" };
    expect(impostorOutcome(wrong, ctx).winner).toBe("artists");

    const tie: GameState = {
      ...vote,
      votes: [
        { by: others[0], target: others[1], stars: 0 },
        { by: others[1], target: others[0], stars: 0 },
      ],
    };
    expect(impostorOutcome(tie, ctx)).toMatchObject({ accused: null, winner: "impostor" });
    expect(impostorOutcome(tie, ctx).tied.sort()).toEqual([others[0], others[1]].sort());
    // The tie: everyone has a moment to choose how to settle it; the tied are shown.
    const settling = nextPhase(tie, ctx, T0).state;
    expect(settling.phase).toBe("tie");
    expect(settling.phaseEndsAt).toBe(T0 + 15_000);
    expect(settling.runoff.sort()).toEqual([others[0], others[1]].sort());
    expect(gameView(settling, ctx, imp).results).toBeNull(); // votes stay private
    expect(phaseDue(settling, ctx, T0 + 1)).toBe(false);
    const picks = (vote: number, draw: number): GameState => ({
      ...settling,
      votes: ctx.players.slice(0, vote + draw).map((p, i) => ({
        by: p.userId,
        target: i < vote ? "vote" : "draw",
        stars: 0,
      })),
    });
    expect(phaseDue(picks(1, 2), ctx, T0 + 1)).toBe(false); // one still choosing
    expect(phaseDue(picks(2, 2), ctx, T0 + 1)).toBe(true);
    expect(gameView(picks(1, 2), ctx, imp).tieVotes).toHaveLength(3); // open to all
    // Most picks win; an even split means vote again.
    expect(tieChoice(picks(1, 3), ctx)).toBe("draw");
    expect(tieChoice(picks(2, 2), ctx)).toBe("vote");
    expect(tieChoice(picks(0, 0), ctx)).toBe("vote");
    // Nobody chose in time: a new vote between the two, a fresh clock, no votes yet.
    const again = nextPhase(settling, ctx, settling.phaseEndsAt!).state;
    expect(again.tieBreak).toBe("vote");
    expect(again.phase).toBe("vote");
    expect(again.votes).toEqual([]);
    expect(again.runoff.sort()).toEqual([others[0], others[1]].sort());
    expect(again.phaseEndsAt).toBe(settling.phaseEndsAt! + 60_000);
    expect(gameView(again, ctx, imp).runoff).toEqual(again.runoff);
    // Tied again: nobody is caught, and the game ends.
    const twice = {
      ...again,
      votes: [
        { by: others[0], target: others[1], stars: 0 },
        { by: others[1], target: others[0], stars: 0 },
      ],
    };
    expect(nextPhase(twice, ctx, T0).state.phase).toBe("results");
    // The second vote can catch the impostor.
    const decided = {
      ...again,
      runoff: [imp, others[0]],
      votes: others.map((u) => ({ by: u, target: imp, stars: 0 })),
    };
    expect(nextPhase(decided, ctx, T0).state.phase).toBe("guess");
  });

  it("a tie settled by drawing one more round: a turn each, then a vote between everyone", () => {
    const vote = runTo(startGame(ctx, T0), ctx, "vote");
    const [a, b, c, d] = ctx.players.map((p) => p.userId);
    const tie: GameState = {
      ...vote,
      votes: [
        { by: a, target: b, stars: 0 },
        { by: b, target: a, stars: 0 },
        { by: c, target: d, stars: 0 },
        { by: d, target: c, stars: 0 },
      ],
    };
    const settling = nextPhase(tie, ctx, T0).state;
    expect(settling.runoff).toHaveLength(4);
    const draw = {
      ...settling,
      votes: [a, b, c].map((u) => ({ by: u, target: "draw", stars: 0 })),
    };
    let s = nextPhase(draw, ctx, T0 + 1).state;
    expect(s.phase).toBe("turns");
    expect(s.votes).toEqual([]);
    expect(s.runoff).toEqual([]);
    expect(s.totalSteps).toBe(8);
    const seen: string[] = [];
    while (s.phase === "turns") {
      const who = turnUser(s)!;
      seen.push(who);
      expect(mayDrawInGame(s, ctx, who, "shared", s.phaseStartedAt + 1)).toBe(true);
      s = nextPhase(s, ctx, s.phaseStartedAt + 1).state;
    }
    expect(seen).toEqual(vote.order); // the same order again
    expect(s.phase).toBe("vote");
    expect(s.tieBreak).toBe("draw");
    // Another tie: settled once only, so the game ends.
    expect(nextPhase({ ...s, votes: tie.votes }, ctx, T0).state.phase).toBe("results");
  });

  it("while voting, everyone sees who has voted, never for whom", () => {
    const vote = runTo(startGame(ctx, T0), ctx, "vote");
    const [a, b] = ctx.players.map((p) => p.userId);
    const s = { ...vote, votes: [{ by: a, target: b, stars: 0 }] };
    const v = gameView(s, ctx, b);
    expect(v.done).toEqual([a]);
    expect(v.myVotes).toEqual([]);
    expect(v.results).toBeNull();
  });
});

describe("Telephone", () => {
  const ctx = ctxOf("telephone", 3);

  it("passes each book to the next person every step", () => {
    expect([0, 1, 2, 3].map(stepKind)).toEqual(["write", "draw", "guess", "draw"]);
    for (let step = 0; step < 3; step++) {
      const handlers = [0, 1, 2].map((b) => bookHandler(ctx, b, step));
      expect(new Set(handlers).size).toBe(3);
      for (const u of ["u0", "u1", "u2"])
        expect(bookHandler(ctx, bookOf(ctx, u, step), step)).toBe(u);
    }
  });

  it("shows you only the step before yours, then everything at the reveal", () => {
    const s0 = startGame(ctx, T0);
    expect(s0.totalSteps).toBe(3);
    const written: GameState = {
      ...s0,
      entries: [0, 1, 2].map((b) => ({
        book: b,
        step: 0,
        by: `u${b}`,
        text: `idea ${b}`,
        canvasId: null,
      })),
      done: ["u0", "u1", "u2"],
    };
    expect(phaseDue(written, ctx, T0 + 1)).toBe(true);
    const moved = nextPhase(written, ctx, T0 + 1);
    expect(moved.effects.createTelephoneCanvases).toBe(1);
    // The server adds the drawing step's canvases:
    const draw: GameState = {
      ...moved.state,
      entries: [
        ...moved.state.entries,
        ...[0, 1, 2].map((b) => ({
          book: b,
          step: 1,
          by: bookHandler(ctx, b, 1),
          text: null,
          canvasId: `d${b}`,
        })),
      ],
    };
    const u1 = gameView(draw, ctx, "u1");
    expect(u1.task).toMatchObject({ kind: "draw", book: 0, prompt: "idea 0", canvasId: "d0" });
    expect(JSON.stringify(u1)).not.toContain("idea 1");
    expect(JSON.stringify(u1)).not.toContain("idea 2");
    expect(mayDrawInGame(draw, ctx, "u1", "d0", draw.phaseStartedAt + 1)).toBe(true);
    expect(mayDrawInGame(draw, ctx, "u1", "d1", draw.phaseStartedAt + 1)).toBe(false);
    expect(canSeeCanvas(draw, ctx, "u0", "d0")).toBe(false);

    const guess = nextPhase(draw, ctx, draw.phaseEndsAt!);
    expect(guess.effects.shareTelephoneStep).toBe(2);
    const g = guess.state;
    expect(gameView(g, ctx, "u2").task).toMatchObject({
      kind: "guess",
      book: 0,
      promptCanvasId: "d0",
    });
    expect(canSeeCanvas(g, ctx, "u2", "d0")).toBe(true);
    expect(canSeeCanvas(g, ctx, "u0", "d0")).toBe(false);

    // Nobody guessed in time: empty entries keep the books in step; then the reveal.
    const reveal = nextPhase(g, ctx, g.phaseEndsAt!);
    expect(reveal.state.phase).toBe("reveal");
    expect(reveal.effects.openTelephoneCanvases).toBe(true);
    expect(reveal.state.entries.filter((e) => e.step === 2)).toHaveLength(3);
    const v = gameView(reveal.state, ctx, "u0");
    expect(v.books).toHaveLength(1);
    expect(v.books[0].entries.map((e) => e.step)).toEqual([0]);

    let r = reveal.state;
    let finished = false;
    let shown = 1;
    while (!finished) {
      const next = revealNext(r, ctx);
      finished = next.finished;
      r = next.state;
      if (!finished) shown++;
    }
    expect(shown).toBe(9); // 3 books × 3 steps
  });
});

describe("guesses", () => {
  it("ignore case, spaces, punctuation and a plural s", () => {
    expect(guessMatches("Ice-Cream!", "ice cream")).toBe(true);
    expect(guessMatches("icecream", "ice cream")).toBe(true);
    expect(guessMatches("cats", "cat")).toBe(true);
    expect(guessMatches("dog", "cat")).toBe(false);
    expect(guessMatches("", "cat")).toBe(false);
  });
});
