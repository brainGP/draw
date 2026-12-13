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
  participant,
  PersonDot,
  PhaseClock,
  useGameAct,
  type GameProps,
} from "./game-room";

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
  return (
    <GameScreen conn={conn} snap={snap} me={me} phaseKey="results" wide>
      <section
        className="rounded-slab bg-paper p-4 text-center sm:p-8"
        data-testid="battle-results"
      >
        <GameTag room={room} />
        <h1 className={headingClasses("title", "mt-3")}>
          {ranking.length ? "And the winner is…" : "Game over"}
        </h1>
        <p className="text-[14px] text-dim">
          Theme: <span className="font-bold text-fg">{g.word}</span>
        </p>

        {ranking.length > 0 && (
          <div className="mt-6 grid grid-cols-3 items-end gap-2 sm:gap-4">
            {podium.map((r, i) =>
              r ? (
                <div key={r.userId} className="flex flex-col items-center">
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
                    />
                    <p className="mt-2 flex items-center justify-center gap-1.5 text-[14px] font-bold">
                      <PersonDot p={participant(room, r.userId)} size={22} />
                      <span className="truncate">
                        {participant(room, r.userId)?.name}
                        {r.userId === me.id && " (you)"}
                      </span>
                    </p>
                    <p className="text-[13px] text-dim tabular-nums">
                      ★ {r.average.toFixed(1)} · {r.votes} vote{r.votes === 1 ? "" : "s"}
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

        {ranking.length > 3 && (
          <ol className="mx-auto mt-6 max-w-md space-y-1.5 text-left">
            {ranking.slice(3).map((r) => (
              <li
                key={r.userId}
                className="flex items-center gap-3 rounded-full bg-daylight px-3 py-1.5 text-[14px]"
              >
                <span className="w-6 text-center font-bold tabular-nums">{r.place}</span>
                <PersonDot p={participant(room, r.userId)} size={24} />
                <span className="min-w-0 flex-1 truncate font-semibold">
                  {participant(room, r.userId)?.name}
                </span>
                <span className="text-dim tabular-nums">★ {r.average.toFixed(1)}</span>
              </li>
            ))}
          </ol>
        )}
        <div className="mt-8 flex justify-center">
          <HomeLink />
        </div>
      </section>
    </GameScreen>
  );
}
