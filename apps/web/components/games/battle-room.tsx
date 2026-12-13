"use client";

import { useState } from "react";
import { ChevronLeft, ChevronRight, Star, Trophy } from "lucide-react";
import { headingClasses } from "@/components/ui/typography";
import { iconButtonClasses } from "@/components/ui/icon-button";
import { cn } from "@/lib/utils";
import { RoomBar, RoomCanvas } from "@/components/rooms/room-view";
import {
  DrawingCard,
  GameBanner,
  GameScreen,
  GameTag,
  HomeLink,
  OutcomeBanner,
  participant,
  PersonDot,
  PhaseClock,
  StarBar,
  Thumb,
  ToneChip,
  useGameAct,
  type GameProps,
} from "./game-room";
import { battleOutcome, ordinal, sharedPlaces } from "@/lib/games/outcome";

const STAR_WORDS = ["", "Meh", "Okay", "Good", "Great", "Legendary!"];

export function BattleRoom(props: GameProps) {
  const { conn, snap, me, person } = props;
  const { room } = snap;
  const g = room.game!;
  const { act } = useGameAct(conn);
  const mine = participant(room, me.id)?.canvasId ?? null;

  if (g.phase === "results" || room.status === "ended") return <BattleResults {...props} />;

  if (g.phase === "word") {
    return (
      <GameScreen conn={conn} snap={snap} me={me} phaseKey="word">
        <section
          className="rounded-slab bg-paper p-6 text-center sm:p-10"
          data-testid="battle-theme"
        >
          <GameTag room={room} />
          <p className="mt-6 text-[15px] font-semibold text-dim">Everyone draws the same theme</p>
          <h1 className={headingClasses("display", "game-zoom mt-2 text-balance")}>{g.word}</h1>
          <p className="mt-6 flex items-center justify-center gap-3 text-[14px] font-semibold">
            Pencils ready… <PhaseClock conn={conn} room={room} />
          </p>
        </section>
      </GameScreen>
    );
  }

  if (g.phase === "draw" && mine) {
    return (
      <RoomCanvas
        key={mine}
        canvasId={mine}
        conn={conn}
        me={me}
        person={person}
        lock={null}
        arrive
        bar={
          <div className="flex max-w-full flex-col items-center">
            <RoomBar conn={conn} snap={snap} me={me} />
            <GameBanner
              conn={conn}
              room={room}
              label="Draw:"
              text={g.word}
              done={g.done.includes(me.id)}
              onDone={() => void act({ action: "done" })}
            />
          </div>
        }
      />
    );
  }

  return <BattleVote {...props} />;
}

function BattleVote({ conn, snap, me, person }: GameProps) {
  const { room } = snap;
  const g = room.game!;
  const { act } = useGameAct(conn);
  const others = room.participants.filter((p) => p.userId !== me.id && p.canvasId);
  const rated = new Map(g.myVotes.map((v) => [v.target, v.stars]));
  // Start at the first drawing you haven't rated.
  const [index, setIndex] = useState(() =>
    Math.max(
      0,
      others.findIndex((p) => !rated.has(p.canvasId!)),
    ),
  );
  const [popped, setPopped] = useState<number | null>(null);
  const current = others[Math.min(index, others.length - 1)];
  const allRated = others.every((p) => rated.has(p.canvasId!));

  const rate = async (stars: number) => {
    if (!current?.canvasId) return;
    setPopped(stars);
    const ok = await act({ action: "vote", target: current.canvasId, stars });
    if (!ok) return;
    // On to the next drawing you haven't rated (after the star has popped).
    setTimeout(() => {
      const next = others.findIndex(
        (p, i) => i > index && !rated.has(p.canvasId!) && p.canvasId !== current.canvasId,
      );
      if (next >= 0) setIndex(next);
      setPopped(null);
    }, 420);
  };

  return (
    <GameScreen conn={conn} snap={snap} me={me} phaseKey="vote">
      <section className="rounded-slab bg-paper p-4 sm:p-6" data-testid="battle-vote">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <GameTag room={room} />
            <h1 className={headingClasses("title", "mt-3")}>Rate the drawings</h1>
            <p className="text-[14px] text-dim">
              Theme: <span className="font-bold text-fg">{g.word}</span>
            </p>
          </div>
          <PhaseClock conn={conn} room={room} />
        </div>

        {current && (
          <div key={current.canvasId} className="settle-in mt-4">
            <DrawingCard
              canvasId={current.canvasId!}
              conn={conn}
              me={me}
              person={person}
              room={room}
              testId="vote-drawing"
              title={
                <span className="flex items-center justify-between gap-2">
                  <span>
                    Drawing {index + 1} of {others.length}
                  </span>
                  <span className="text-dim">by {current.name}</span>
                </span>
              }
            />
          </div>
        )}

        <div className="mt-4 flex items-center justify-between gap-2">
          <button
            type="button"
            className={iconButtonClasses()}
            aria-label="Previous drawing"
            disabled={index === 0}
            onClick={() => setIndex((i) => Math.max(0, i - 1))}
          >
            <ChevronLeft size={20} />
          </button>
          <div className="flex flex-col items-center gap-1">
            <div
              className="flex gap-1"
              role="radiogroup"
              aria-label="Your rating"
              data-testid="stars"
            >
              {[1, 2, 3, 4, 5].map((n) => {
                const on = (rated.get(current?.canvasId ?? "") ?? popped ?? 0) >= n;
                return (
                  <button
                    key={n}
                    type="button"
                    role="radio"
                    aria-checked={rated.get(current?.canvasId ?? "") === n}
                    aria-label={`${n} star${n > 1 ? "s" : ""}`}
                    onClick={() => void rate(n)}
                    className="rounded-full p-1.5 transition-transform hover:scale-110 active:scale-95"
                  >
                    <Star
                      size={34}
                      className={cn(
                        on ? "fill-sunshine text-midnight" : "text-midnight/25",
                        popped === n && "star-pop",
                      )}
                      strokeWidth={2}
                    />
                  </button>
                );
              })}
            </div>
            <p className="h-5 text-[13px] font-semibold text-dim">
              {STAR_WORDS[rated.get(current?.canvasId ?? "") ?? popped ?? 0]}
            </p>
          </div>
          <button
            type="button"
            className={iconButtonClasses()}
            aria-label="Next drawing"
            disabled={index >= others.length - 1}
            onClick={() => setIndex((i) => Math.min(others.length - 1, i + 1))}
          >
            <ChevronRight size={20} />
          </button>
        </div>

        <ul className="mt-3 flex flex-wrap justify-center gap-1.5" aria-label="Drawings">
          {others.map((p, i) => (
            <li key={p.userId}>
              <button
                type="button"
                onClick={() => setIndex(i)}
                aria-label={`${p.name}'s drawing${rated.has(p.canvasId!) ? ", rated" : ""}`}
                className={cn(
                  "size-3 rounded-full transition-[transform,background-color]",
                  i === index
                    ? "scale-125 bg-midnight"
                    : rated.has(p.canvasId!)
                      ? "bg-grass"
                      : "bg-elev",
                )}
              />
            </li>
          ))}
        </ul>
        {allRated && (
          <p
            className="settle-in mt-4 rounded-full bg-grass/25 px-4 py-2 text-center text-[14px] font-semibold"
            data-testid="votes-done"
          >
            All rated! You can change a rating until time is up.
          </p>
        )}
      </section>
    </GameScreen>
  );
}

function BattleResults({ conn, snap, me, person }: GameProps) {
  const { room } = snap;
  const g = room.game!;
  const ranking = g.results?.ranking ?? [];
  const podium = [ranking[1], ranking[0], ranking[2]]; // 2nd, 1st, 3rd: winner in the middle
  // By place, so drawings that tie stand at the same height.
  const height = (place: number) => (place === 1 ? "h-32" : place === 2 ? "h-24" : "h-16");
  const delays = [500, 900, 200];
  const shared = sharedPlaces(ranking);
  const mine = battleOutcome(ranking, me.id);
  const name = (id: string) => participant(room, id)?.name ?? "Someone";
  const winners = ranking.filter((r) => r.place === 1);
  const rest = ranking.slice(3);
  return (
    <GameScreen conn={conn} snap={snap} me={me} phaseKey="results" wide>
      <section
        className="rounded-slab bg-paper p-4 text-center sm:p-8"
        data-testid="battle-results"
      >
        <GameTag room={room} />
        <h1 className={headingClasses("title", "mt-3")}>
          {ranking.length
            ? winners.length > 1
              ? "It's a tie at the top!"
              : "And the winner is…"
            : "Game over"}
        </h1>
        <p className="text-[14px] text-dim">
          Theme: <span className="font-bold text-fg">{g.word}</span>
          {ranking.length > 0 && ` · ${ranking.length} drawings`}
        </p>

        {mine && (
          <OutcomeBanner
            className="mx-auto mt-5 max-w-lg"
            delay={1300}
            tone={mine.tone}
            title={
              mine.tone === "win"
                ? "You won!"
                : mine.tone === "tie"
                  ? "You tied for 1st!"
                  : `You came ${ordinal(mine.place)} of ${mine.of}`
            }
            detail={
              mine.tone === "win"
                ? "Best drawing in the room. Take a bow."
                : mine.tone === "tie"
                  ? `Sharing the top spot with ${mine.tiedWith.map(name).join(", ")}.`
                  : `${winners.map((w) => name(w.userId)).join(" and ")} took 1st.${
                      mine.tiedWith.length
                        ? ` Level with ${mine.tiedWith.map(name).join(", ")}.`
                        : ""
                    }`
            }
          />
        )}

        {ranking.length > 0 && (
          <div className="mt-6 grid grid-cols-3 items-end gap-2 sm:gap-4">
            {podium.map((r, i) =>
              r ? (
                <div key={r.userId} className="flex min-w-0 flex-col items-center">
                  <div
                    className="game-zoom w-full"
                    style={{ "--d": `${delays[i] + 300}ms` } as React.CSSProperties}
                  >
                    <DrawingCard
                      canvasId={r.canvasId}
                      conn={conn}
                      me={me}
                      person={person}
                      room={room}
                      testId={`podium-${r.place}`}
                      className={cn(r.userId === me.id && "ring-[3px] ring-midnight")}
                    />
                    <p className="mt-2 flex min-w-0 items-center justify-center gap-1.5 text-[14px] font-bold">
                      <PersonDot p={participant(room, r.userId)} size={22} />
                      <span className="truncate">
                        {name(r.userId)}
                        {r.userId === me.id && " (you)"}
                      </span>
                    </p>
                    <p className="flex flex-wrap items-center justify-center gap-x-1.5 gap-y-1 text-[13px] text-dim tabular-nums">
                      <span className="whitespace-nowrap">
                        ★ {r.average.toFixed(1)}
                        {/* Phones: three columns are narrow, the vote count waits for the list. */}
                        <span className="hidden sm:inline">
                          {" "}
                          · {r.votes} vote{r.votes === 1 ? "" : "s"}
                        </span>
                      </span>
                      {shared.has(r.place) && <ToneChip tone="tie">Tie</ToneChip>}
                    </p>
                  </div>
                  <div
                    className={cn(
                      "podium-rise mt-2 flex w-full items-start justify-center rounded-t-[18px] pt-2 text-[22px] font-extrabold",
                      height(r.place),
                      r.place === 1
                        ? "bg-sunshine"
                        : r.place === 2
                          ? "bg-sky/60"
                          : "bg-tangerine/50",
                    )}
                    style={{ "--d": `${delays[i]}ms` } as React.CSSProperties}
                  >
                    {r.place === 1 ? <Trophy size={26} aria-label="1st" /> : `${r.place}`}
                  </div>
                </div>
              ) : (
                <div key={i} />
              ),
            )}
          </div>
        )}

        {rest.length > 0 && (
          <>
            <h2 className="mt-8 mb-3 text-left text-[15px] font-extrabold">Everyone else</h2>
            {/* Up to 13 more: two or three to a row, each with its drawing. */}
            <ol
              className="grid gap-2 text-left sm:grid-cols-2 lg:grid-cols-3"
              data-testid="ranking"
            >
              {rest.map((r, i) => {
                const you = r.userId === me.id;
                return (
                  <li
                    key={r.userId}
                    className={cn(
                      "game-flip flex items-center gap-3 rounded-[20px] bg-daylight p-2 pr-3",
                      you && "ring-[3px] ring-midnight",
                    )}
                    style={{ "--d": `${1500 + i * 60}ms` } as React.CSSProperties}
                    data-testid={`rank-${r.place}`}
                  >
                    <span
                      className={cn(
                        "flex size-8 shrink-0 items-center justify-center rounded-full text-[13px] font-extrabold tabular-nums",
                        shared.has(r.place) ? "bg-sunshine" : "bg-paper",
                      )}
                      title={
                        shared.has(r.place) ? `Tied for ${ordinal(r.place)}` : ordinal(r.place)
                      }
                    >
                      {r.place}
                    </span>
                    <Thumb
                      canvasId={r.canvasId}
                      conn={conn}
                      me={me}
                      person={person}
                      room={room}
                      className="h-14"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="flex min-w-0 items-center gap-1.5 text-[14px] font-bold">
                        <PersonDot p={participant(room, r.userId)} size={20} />
                        <span className="truncate">
                          {name(r.userId)}
                          {you && " (you)"}
                        </span>
                        {shared.has(r.place) && <ToneChip tone="tie">Tie</ToneChip>}
                      </span>
                      <StarBar average={r.average} votes={r.votes} />
                    </span>
                  </li>
                );
              })}
            </ol>
          </>
        )}
        <div className="mt-8 flex justify-center">
          <HomeLink />
        </div>
      </section>
    </GameScreen>
  );
}
