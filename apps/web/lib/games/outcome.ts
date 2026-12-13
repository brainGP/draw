import { guessMatches, normalizeWord } from "./words";

/**
 * How a game went, for the results screens: your own outcome (win, lose or tie, shown green,
 * red and yellow), the impostor vote tally, and whether a telephone chain survived. Pure
 * functions of the results the server sends, so every screen and test agrees.
 */
export type Tone = "win" | "lose" | "tie";

type Ranked = { userId: string; place: number; average: number; votes: number };

/** Draw Battle, for one person: 1st alone wins, sharing 1st is a tie, anything else loses. */
export function battleOutcome(
  ranking: readonly Ranked[],
  me: string,
): { tone: Tone; place: number; of: number; tiedWith: string[] } | null {
  const mine = ranking.find((r) => r.userId === me);
  if (!mine) return null;
  const tiedWith = ranking
    .filter((r) => r.place === mine.place && r.userId !== me)
    .map((r) => r.userId);
  const tone: Tone = mine.place !== 1 ? "lose" : tiedWith.length ? "tie" : "win";
  return { tone, place: mine.place, of: ranking.length, tiedWith };
}

/** Places that more than one drawing shares. */
export function sharedPlaces(ranking: readonly Ranked[]): Set<number> {
  const seen = new Map<number, number>();
  for (const r of ranking) seen.set(r.place, (seen.get(r.place) ?? 0) + 1);
  return new Set([...seen].filter(([, n]) => n > 1).map(([p]) => p));
}

/** 1st, 2nd, 3rd, 4th, 11th, 12th, 13th, 21st... */
export function ordinal(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
}

export type TallyRow = {
  target: string;
  voters: string[];
  /** Most votes (one of several if `tied`). */
  top: boolean;
};

/** Impostor votes per accused person, most first (ties keep the order of first vote). */
export function voteTally(accusations: readonly { by: string; target: string }[]): {
  rows: TallyRow[];
  tied: boolean;
} {
  const by = new Map<string, string[]>();
  for (const a of accusations) by.set(a.target, [...(by.get(a.target) ?? []), a.by]);
  const rows = [...by].map(([target, voters]) => ({ target, voters, top: false }));
  rows.sort((a, b) => b.voters.length - a.voters.length);
  const most = rows[0]?.voters.length ?? 0;
  for (const r of rows) r.top = most > 0 && r.voters.length === most;
  return { rows, tied: rows.filter((r) => r.top).length > 1 };
}

/** Impostor, for one person: did your side win? */
export function impostorTone(
  winner: "artists" | "impostor" | null,
  role: "artist" | "impostor" | null,
): Tone | null {
  if (!winner || !role) return null;
  return (winner === "impostor") === (role === "impostor") ? "win" : "lose";
}

const SMALL = new Set(
  "a an the of on in at to with and or is are was its it his her their my your our by for from into onto up".split(
    " ",
  ),
);
const words = (s: string) =>
  new Set(
    normalizeWord(s)
      .split(" ")
      .filter((w) => w && !SMALL.has(w))
      .map((w) => w.replace(/s$/, "")),
  );

/**
 * Telephone: did the last guess still say the first sentence? "match" (the same, or nearly
 * every word made it), "close" (some of it did), "lost" (none of it). Null when the chain
 * doesn't end on a written guess.
 */
export function chainVerdict(
  first: string | null | undefined,
  last: string | null | undefined,
): "match" | "close" | "lost" | null {
  if (!first?.trim() || last == null) return null;
  if (!last.trim()) return "lost";
  if (guessMatches(last, first)) return "match";
  const a = words(first);
  const b = words(last);
  if (a.size === 0) return null;
  let common = 0;
  for (const w of a) if (b.has(w)) common++;
  const share = common / a.size;
  return share >= 0.8 ? "match" : share >= 0.3 ? "close" : "lost";
}

export const VERDICT_TONE = { match: "win", close: "tie", lost: "lose" } as const;
