"use client";

import { useState } from "react";
import { Star, Trophy } from "lucide-react";
import { headingClasses } from "@/components/ui/typography";
import { cn } from "@/lib/utils";
import { RoomBar, RoomCanvas } from "@/components/rooms/room-view";
import {
  DrawingCard,
  GameBanner,
  GameScreen,
  GameTag,
  HomeLink,
  PlayAgain,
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
import { Fireworks } from "./fireworks";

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

/**
 * Rating: the drawings come up one at a time, the same one for everyone at once. All but its
 * artist give it 1–5 stars; it moves on when everyone has (or its clock runs out). The artist
 * watches the others rate theirs.
 */
function BattleVote({ conn, snap, me, person }: GameProps) {
  const { room } = snap;
  const g = room.game!;
  const { act } = useGameAct(conn);
  const up = participant(room, g.turnUserId);
  const mine = g.turnUserId === me.id;
  const raters = room.participants.filter((p) => p.userId !== g.turnUserId);
  const rated = new Map(g.myVotes.map((v) => [v.target, v.stars]));
  const myStars = up?.canvasId ? rated.get(up.canvasId) : undefined;
  const [popped, setPopped] = useState<{ step: number; stars: number } | null>(null);
  const pop = popped?.step === g.step ? popped.stars : null;
  const shown = myStars ?? pop ?? 0;

  const rate = async (stars: number) => {
    if (!up?.canvasId || mine) return;
    setPopped({ step: g.step, stars });
    await act({ action: "vote", target: up.canvasId, stars });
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

        {/* Progress: one dot per drawing. */}
        <ol className="mt-4 flex items-center gap-1.5" aria-label="Drawings">
          {Array.from({ length: g.totalSteps }, (_, i) => (
            <li
              key={i}
              className={cn(
                "h-1.5 flex-1 rounded-full transition-colors duration-300",
                i < g.step ? "bg-grass" : i === g.step ? "bg-midnight" : "bg-elev",
              )}
            />
          ))}
        </ol>

        {up?.canvasId && (
          <div key={up.canvasId} className="battle-slide-in mt-4">
            <DrawingCard
              canvasId={up.canvasId}
              conn={conn}
              me={me}
              person={person}
              room={room}
              testId="vote-drawing"
              title={
                <span className="flex items-center justify-between gap-2">
                  <span>
                    Drawing {g.step + 1} of {g.totalSteps}
                  </span>
                  <span className="text-dim">{mine ? "yours" : `by ${up.name}`}</span>
                </span>
              }
            />
          </div>
        )}

        {mine ? (
          <p
            className="settle-in mt-4 rounded-full bg-sky/25 px-4 py-2.5 text-center text-[14px] font-semibold"
            data-testid="own-drawing"
          >
            This one&apos;s yours! Everyone else is rating it…
          </p>
        ) : (
          <div className="mt-4 flex flex-col items-center gap-1">
            <div
              className="flex gap-1"
              role="radiogroup"
              aria-label="Your rating"
              data-testid="stars"
            >
              {[1, 2, 3, 4, 5].map((n) => (
                <button
                  key={n}
                  type="button"
                  role="radio"
                  aria-checked={myStars === n}
                  aria-label={`${n} star${n > 1 ? "s" : ""}`}
                  onClick={() => void rate(n)}
                  className="rounded-full p-1.5 transition-transform hover:scale-110 active:scale-95"
                >
                  <Star
                    size={38}
                    className={cn(
                      shown >= n ? "fill-sunshine text-midnight" : "text-midnight/25",
                      pop === n && "star-pop",
                    )}
                    strokeWidth={2}
                  />
                </button>
              ))}
            </div>
            <p className="h-5 text-[13px] font-semibold text-dim">{STAR_WORDS[shown]}</p>
          </div>
        )}

        {/* Who has rated this one (not what they gave). */}
        <div
          className="mt-3 flex flex-wrap items-center justify-center gap-1.5"
          data-testid="raters"
        >
          {raters.map((p) => {
            const done = g.done.includes(p.userId);
            return (
              <span
                key={p.userId}
                title={`${p.name}${done ? " has rated" : " is rating…"}`}
                className={cn(
                  "relative rounded-full transition-[opacity,transform] duration-300",
                  done ? "scale-100 opacity-100" : "scale-90 opacity-40",
                )}
              >
                <PersonDot p={p} size={26} />
                {done && (
                  <span className="star-pop absolute -right-1 -bottom-1 flex size-3.5 items-center justify-center rounded-full bg-grass ring-2 ring-paper" />
                )}
              </span>
            );
          })}
        </div>
        <p className="mt-2 text-center text-[13px] font-semibold text-dim tabular-nums">
          {g.done.length} of {raters.length} rated
          {!mine && myStars ? " · you can change yours until it moves on" : ""}
        </p>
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
  // Third rises first, then second, then the winner, then fireworks.
  const delays = [1300, 2400, 200];
  const shared = sharedPlaces(ranking);
  const mine = battleOutcome(ranking, me.id);
  const name = (id: string) => participant(room, id)?.name ?? "Someone";
  const winners = ranking.filter((r) => r.place === 1);
  const rest = ranking.slice(3);
  return (
    <GameScreen conn={conn} snap={snap} me={me} phaseKey="results" wide>
      <section
        className="relative overflow-hidden rounded-slab bg-paper p-4 text-center sm:p-8"
        data-testid="battle-results"
      >
        {ranking.length > 0 && <Fireworks delay={3100} />}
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
          <div className="relative mt-6 grid grid-cols-3 items-end gap-2 overflow-hidden pt-2 sm:gap-4">
            {podium.map((r, i) =>
              r ? (
                <div
                  key={r.userId}
                  className="podium-up flex min-w-0 flex-col items-center"
                  style={{ "--d": `${delays[i]}ms` } as React.CSSProperties}
                  data-place={r.place}
                >
                  <div
                    className={cn("w-full", r.place === 1 && "podium-winner")}
                    style={{ "--d": `${delays[i] + 650}ms` } as React.CSSProperties}
                  >
                    <DrawingCard
                      canvasId={r.canvasId}
                      conn={conn}
                      me={me}
                      person={person}
                      room={room}
                      testId={`podium-${r.place}`}
                      still
                      timelapse={
                        r.userId === me.id ? "Your drawing" : `${name(r.userId)}'s drawing`
                      }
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
                      "mt-2 flex w-full items-start justify-center rounded-t-[18px] pt-2 text-[22px] font-extrabold",
                      height(r.place),
                      r.place === 1
                        ? "bg-sunshine"
                        : r.place === 2
                          ? "bg-sky/60"
                          : "bg-tangerine/50",
                    )}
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
        <div className="mt-8 flex flex-wrap justify-center gap-2">
          <PlayAgain conn={conn} room={room} me={me} />
          <HomeLink />
        </div>
      </section>
    </GameScreen>
  );
}
