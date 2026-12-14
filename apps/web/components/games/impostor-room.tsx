"use client";

import { useEffect, useRef, useState } from "react";
import { Drama, Paintbrush, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/field";
import { headingClasses } from "@/components/ui/typography";
import type { Studio } from "@/lib/drawing/studio";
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
  TONE_STYLE,
  ToneChip,
  useGameAct,
  type GameProps,
} from "./game-room";
import { impostorTone, voteTally, type Tone } from "@/lib/games/outcome";

export function ImpostorRoom(props: GameProps) {
  const { conn, snap, me } = props;
  const { room } = snap;
  const g = room.game!;
  if (g.phase === "results" || room.status === "ended") return <ImpostorResults {...props} />;
  if (g.phase === "role") {
    const impostor = g.role === "impostor";
    return (
      <GameScreen conn={conn} snap={snap} me={me} phaseKey="role">
        <section
          className={cn(
            "game-flip rounded-slab p-6 text-center sm:p-10",
            impostor ? "bg-midnight text-paper" : "bg-paper",
          )}
          data-testid="impostor-role"
          data-role={g.role ?? ""}
        >
          <span
            className={cn(
              "mx-auto flex size-16 items-center justify-center rounded-full",
              impostor ? "bg-tangerine text-midnight" : "bg-grass/40",
            )}
          >
            {impostor ? <Drama size={30} aria-hidden /> : <Paintbrush size={28} aria-hidden />}
          </span>
          {impostor ? (
            <>
              <h1 className={headingClasses("page", "mt-4")}>You&apos;re the impostor!</h1>
              <p className="mt-3 text-[15px] text-paper/80">
                You don&apos;t know the word. It&apos;s something from
              </p>
              <p
                className="game-zoom mt-1 text-3xl font-extrabold"
                style={{ "--d": "250ms" } as React.CSSProperties}
              >
                {g.category}
              </p>
              <p className="mt-4 text-[14px] text-paper/70">
                Watch the others, blend in with your stroke, and don&apos;t get caught.
              </p>
            </>
          ) : (
            <>
              <h1 className={headingClasses("section", "mt-4 text-dim")}>The secret word is</h1>
              <p
                className={headingClasses("display", "game-zoom mt-2")}
                data-testid="impostor-word"
              >
                {g.word}
              </p>
              <p className="mt-4 text-[14px] text-dim">
                One of you doesn&apos;t know it. Draw so friends can tell you know it, but
                don&apos;t give it away!
              </p>
            </>
          )}
          <div className="mt-6 flex justify-center">
            <PhaseClock conn={conn} room={room} />
          </div>
        </section>
      </GameScreen>
    );
  }
  if (g.phase === "turns") return <ImpostorTurns {...props} />;
  if (g.phase === "vote") return <ImpostorVote {...props} />;
  return <ImpostorGuess {...props} />;
}

function ImpostorTurns({ conn, snap, me, person }: GameProps) {
  const { room } = snap;
  const g = room.game!;
  const { act } = useGameAct(conn);
  const canvasId = room.participants[0]?.canvasId;
  const myTurn = g.turnUserId === me.id;
  // Your turn is `strokesPerTurn` strokes; after the last the canvas locks until the next
  // person's turn. Strokes are counted per turn (the step).
  const per = Math.max(1, g.strokesPerTurn);
  const [drawn, setDrawn] = useState({ step: -1, n: 0 });
  const mine = drawn.step === g.step ? drawn.n : 0;
  const sent = mine >= per;
  const drawer = participant(room, g.turnUserId);
  const lock = !myTurn
    ? `${drawer?.name ?? "Someone"} is drawing…`
    : sent
      ? "Nice! Passing it on…"
      : null;
  if (!canvasId) return null;
  return (
    <RoomCanvas
      key={canvasId}
      canvasId={canvasId}
      conn={conn}
      me={me}
      person={person}
      lock={lock}
      bar={
        <div className="flex max-w-full flex-col items-center">
          <RoomBar conn={conn} snap={snap} me={me} />
          <GameBanner
            conn={conn}
            room={room}
            label={g.role === "impostor" ? "You're the impostor · Category:" : "The word:"}
            text={g.role === "impostor" ? g.category : g.word}
          >
            <span className="text-[13px] font-semibold text-dim tabular-nums">
              Turn {Math.min(g.step + 1, g.totalSteps)} of {g.totalSteps}
            </span>
          </GameBanner>
          <TurnStrip room={room} me={me.id} left={myTurn ? per - mine : per} per={per} />
        </div>
      }
    >
      {(studio: Studio) => (
        <OneStroke
          studio={studio}
          active={myTurn && !sent}
          onStroke={() => {
            const n = mine + 1;
            setDrawn({ step: g.step, n });
            if (n >= per) void act({ action: "done" }, true);
          }}
        />
      )}
    </RoomCanvas>
  );
}

/** Calls `onStroke` after each stroke of yours while `active`. */
function OneStroke({
  studio,
  active,
  onStroke,
}: {
  studio: Studio;
  active: boolean;
  onStroke: () => void;
}) {
  const cb = useRef(onStroke);
  useEffect(() => {
    cb.current = onStroke;
  });
  useEffect(() => {
    if (!active) return;
    return studio.onCommit(() => cb.current());
  }, [studio, active]);
  return null;
}

/** Everyone's avatar in drawing order; the one drawing now is raised. */
function TurnStrip({
  room,
  me,
  left,
  per,
}: {
  room: GameProps["snap"]["room"];
  me: string;
  /** Strokes left in your turn. */
  left: number;
  per: number;
}) {
  const g = room.game!;
  const mine = g.turnUserId === me;
  return (
    <div className="pointer-events-auto mt-2 flex flex-col items-center gap-1.5">
      <ol
        className="flex items-end gap-1 rounded-full bg-paper/90 px-2 py-1"
        aria-label="Drawing order"
      >
        {g.order.map((u) => {
          const now = u === g.turnUserId;
          return (
            <li
              key={u}
              className={cn("transition-transform duration-300", now && "-translate-y-1 scale-110")}
              title={participant(room, u)?.name}
            >
              <span
                className={cn("block rounded-full", now && "ring-2 ring-midnight ring-offset-1")}
              >
                <PersonDot p={participant(room, u)} size={now ? 30 : 24} />
              </span>
            </li>
          );
        })}
      </ol>
      {mine && (
        <p
          key={g.step}
          className="game-zoom rounded-full bg-midnight px-4 py-1.5 text-[14px] font-bold text-paper"
          data-testid="your-turn"
        >
          {left >= per
            ? `Your turn: ${per === 1 ? "one stroke" : `${per} strokes`}!`
            : left > 0
              ? `${left} more stroke${left === 1 ? "" : "s"}!`
              : "Done!"}
        </p>
      )}
    </div>
  );
}

function ImpostorVote({ conn, snap, me, person }: GameProps) {
  const { room } = snap;
  const g = room.game!;
  const { act, busy } = useGameAct(conn);
  const canvasId = room.participants[0]?.canvasId;
  const picked = g.myVotes[0]?.target ?? null;
  return (
    <GameScreen conn={conn} snap={snap} me={me} phaseKey="vote" wide>
      <section
        className="grid gap-4 rounded-slab bg-paper p-4 sm:p-6 md:grid-cols-[1.3fr_1fr]"
        data-testid="impostor-vote"
      >
        {canvasId && (
          <DrawingCard canvasId={canvasId} conn={conn} me={me} person={person} room={room} />
        )}
        <div>
          <div className="flex items-center justify-between gap-2">
            <GameTag room={room} />
            <PhaseClock conn={conn} room={room} />
          </div>
          <h1 className={headingClasses("title", "mt-3")}>Who&apos;s the impostor?</h1>
          <p className="text-[14px] text-dim">
            {g.role === "impostor"
              ? "Point at someone else. Nobody knows it's you… yet."
              : "Pick who you think didn't know the word."}
          </p>
          <ul className="mt-4 space-y-1.5">
            {room.participants
              .filter((p) => p.userId !== me.id)
              .map((p) => (
                <li key={p.userId}>
                  <button
                    type="button"
                    disabled={busy !== null}
                    aria-pressed={picked === p.userId}
                    onClick={() => void act({ action: "vote", target: p.userId })}
                    data-testid={`accuse-${p.name}`}
                    className={cn(
                      "flex w-full items-center gap-3 rounded-full border-2 px-2 py-1.5 text-left text-[15px] font-semibold transition-colors",
                      picked === p.userId
                        ? "border-midnight bg-tangerine/30"
                        : "border-transparent bg-daylight hover:bg-elev",
                    )}
                  >
                    <PersonDot p={p} size={30} />
                    <span className="min-w-0 flex-1 truncate">{p.name}</span>
                    {picked === p.userId && <Search size={16} aria-hidden className="mr-2" />}
                  </button>
                </li>
              ))}
          </ul>
          {picked && (
            <p className="settle-in mt-3 text-[13px] font-semibold text-dim">
              Vote in for {participant(room, picked)?.name}. You can change it until time is up.
            </p>
          )}
        </div>
      </section>
    </GameScreen>
  );
}

function ImpostorGuess({ conn, snap, me }: GameProps) {
  const { room } = snap;
  const g = room.game!;
  const { act, busy } = useGameAct(conn);
  const [text, setText] = useState("");
  const caught = participant(room, g.results?.accused);
  const isImpostor = g.role === "impostor";
  return (
    <GameScreen conn={conn} snap={snap} me={me} phaseKey="guess">
      <section
        className="rounded-slab bg-paper p-6 text-center sm:p-10"
        data-testid="impostor-guess"
      >
        <div className="game-zoom mx-auto w-fit">
          <PersonDot p={caught} size={72} />
        </div>
        <h1 className={headingClasses("page", "mt-4")}>
          {isImpostor ? "You've been caught!" : `${caught?.name ?? "Someone"} was the impostor!`}
        </h1>
        {isImpostor ? (
          <form
            className="mx-auto mt-5 flex max-w-sm gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (text.trim()) void act({ action: "guess", text });
            }}
          >
            <Input
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder="Guess the word to steal the win"
              maxLength={60}
              autoFocus
              aria-label="Your guess"
            />
            <Button type="submit" disabled={busy !== null || !text.trim()}>
              Guess
            </Button>
          </form>
        ) : (
          <p className="mt-3 text-[15px] text-dim">
            But they still get one guess at the word. If they name it, they win anyway!
          </p>
        )}
        <div className="mt-6 flex justify-center">
          <PhaseClock conn={conn} room={room} />
        </div>
      </section>
    </GameScreen>
  );
}

function ImpostorResults({ conn, snap, me, person }: GameProps) {
  const { room } = snap;
  const g = room.game!;
  const r = g.results;
  const impostor = participant(room, r?.impostorId);
  const artistsWin = r?.winner === "artists";
  const tone = impostorTone(r?.winner ?? null, g.role);
  const canvasId = room.participants[0]?.canvasId;
  const name = (id: string | null | undefined) => participant(room, id)?.name ?? "Someone";
  const tally = voteTally(r?.accusations ?? []);
  const most = tally.rows[0]?.voters.length ?? 1;
  const voted = new Set((r?.accusations ?? []).map((a) => a.by));
  const silent = room.participants.filter((p) => !voted.has(p.userId));
  const artists = room.participants.filter((p) => p.userId !== r?.impostorId);
  const winners = artistsWin ? artists : impostor ? [impostor] : [];
  const losers = artistsWin ? (impostor ? [impostor] : []) : artists;
  // How the vote went, in the same colours: caught the impostor (green), voted out someone
  // who knew the word (red), or a tie (yellow).
  const rowTone = (target: string, top: boolean): Tone | null =>
    !top ? null : tally.tied ? "tie" : target === r?.impostorId ? "win" : "lose";
  const why = !r
    ? null
    : r.caught
      ? r.guessedRight
        ? `${name(r.impostorId)} was caught, then named the word: “${r.guess}”. Sneaky!`
        : r.guess
          ? `${name(r.impostorId)} was caught and guessed “${r.guess}”: wrong.`
          : `${name(r.impostorId)} was caught and didn't guess in time.`
      : r.accused
        ? `Most votes went to ${name(r.accused)}, who knew the word.`
        : tally.rows.length
          ? "The vote was a tie, so nobody was caught."
          : "Nobody voted, so nobody was caught.";

  return (
    <GameScreen conn={conn} snap={snap} me={me} phaseKey="results" wide>
      <section
        className="rounded-slab bg-paper p-4 sm:p-6"
        data-testid="impostor-results"
        data-winner={r?.winner ?? ""}
      >
        <div className="flex flex-col items-center text-center">
          <GameTag room={room} />
          <h1 className={headingClasses("page", "game-zoom mt-3")}>
            {!r?.winner ? "Game over" : artistsWin ? "The artists win!" : "The impostor wins!"}
          </h1>
          {tone && (
            <OutcomeBanner
              className="mt-4 w-full max-w-lg"
              delay={250}
              tone={tone}
              title={tone === "win" ? "You win!" : "You lose this time"}
              detail={why}
            />
          )}
          {!tone && why && <p className="mt-3 text-[14px] text-dim">{why}</p>}
        </div>

        <div className="mt-6 grid gap-4 md:grid-cols-2">
          <div className="space-y-4">
            {/* The reveal: who it was, and the word. */}
            <div
              className="game-flip flex items-center gap-3 rounded-[24px] bg-midnight p-3 pr-5 text-paper"
              style={{ "--d": "500ms" } as React.CSSProperties}
            >
              <PersonDot p={impostor} size={48} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[17px] font-extrabold">
                  {impostor?.name ?? "Nobody"}
                  {r?.impostorId === me.id && " (you)"}
                </span>
                <span className="text-[13px] text-paper/70">was the impostor</span>
              </span>
              <span className="text-right">
                <span className="block text-[11px] font-bold tracking-wide text-paper/60 uppercase">
                  The word
                </span>
                <span className="text-[18px] font-extrabold">{r?.word ?? g.word}</span>
              </span>
            </div>

            {/* Teams: who won and who lost. */}
            {r?.winner && (
              <div className="grid gap-2 sm:grid-cols-2">
                {(
                  [
                    ["win", "Won", winners],
                    ["lose", "Lost", losers],
                  ] as const
                ).map(([t, label, people]) => (
                  <div
                    key={t}
                    className={cn("rounded-[20px] p-3", TONE_STYLE[t].panel)}
                    data-testid={`team-${t}`}
                  >
                    <p className="mb-2 flex items-center gap-2 text-[13px] font-extrabold">
                      <ToneChip tone={t}>{label}</ToneChip>
                      <span className="text-dim">
                        {people.length === 1 && people[0]?.userId === r.impostorId
                          ? "The impostor"
                          : `${people.length} ${people.length === 1 ? "artist" : "artists"}`}
                      </span>
                    </p>
                    <ul className="flex flex-wrap gap-1">
                      {people.map((p) => (
                        <li
                          key={p.userId}
                          title={p.name}
                          className="flex items-center gap-1 rounded-full bg-paper/80 py-0.5 pr-2 pl-0.5 text-[12px] font-semibold"
                        >
                          <PersonDot p={p} size={20} />
                          <span className="max-w-[7rem] truncate">
                            {p.name}
                            {p.userId === me.id && " (you)"}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            )}

            {/* The vote, as a tally that stays short with 16 people. */}
            {r && (
              <div>
                <h2 className="mb-2 flex items-center gap-2 text-[15px] font-extrabold">
                  The vote
                  {tally.tied && <ToneChip tone="tie">Tie</ToneChip>}
                </h2>
                {tally.rows.length === 0 ? (
                  <p className="rounded-[20px] bg-daylight p-3 text-[14px] text-dim">
                    Nobody voted.
                  </p>
                ) : (
                  <ol className="space-y-1.5" data-testid="vote-tally">
                    {tally.rows.map((row, i) => {
                      const t = rowTone(row.target, row.top);
                      const isImpostor = row.target === r.impostorId;
                      return (
                        <li
                          key={row.target}
                          className={cn(
                            "game-flip rounded-[18px] p-2 pr-3",
                            t ? TONE_STYLE[t].panel : "bg-daylight",
                          )}
                          style={{ "--d": `${700 + i * 70}ms` } as React.CSSProperties}
                          data-testid={`tally-${row.target}`}
                          data-tone={t ?? ""}
                        >
                          <div className="flex items-center gap-2">
                            <PersonDot p={participant(room, row.target)} size={28} />
                            <span className="min-w-0 truncate text-[14px] font-bold">
                              {name(row.target)}
                              {row.target === me.id && " (you)"}
                            </span>
                            {isImpostor && <ToneChip tone="lose">Impostor</ToneChip>}
                            <span className="ml-auto shrink-0 text-[13px] font-bold tabular-nums">
                              {row.voters.length} vote{row.voters.length === 1 ? "" : "s"}
                            </span>
                          </div>
                          <div className="mt-1.5 flex items-center gap-2 pl-9">
                            <span
                              className="relative h-2 flex-1 overflow-hidden rounded-full bg-paper"
                              aria-hidden
                            >
                              <span
                                className={cn(
                                  "absolute inset-y-0 left-0 rounded-full",
                                  t ? TONE_STYLE[t].solid : "bg-midnight/30",
                                )}
                                style={{ width: `${(row.voters.length / most) * 100}%` }}
                              />
                            </span>
                            <span
                              className="flex shrink-0 -space-x-1.5"
                              aria-label={`Voted by ${row.voters.map(name).join(", ")}`}
                            >
                              {row.voters.slice(0, 6).map((v) => (
                                <span key={v} title={name(v)}>
                                  <PersonDot p={participant(room, v)} size={20} />
                                </span>
                              ))}
                              {row.voters.length > 6 && (
                                <span className="flex size-5 items-center justify-center rounded-full border-2 border-paper bg-elev text-[9px] font-bold">
                                  +{row.voters.length - 6}
                                </span>
                              )}
                            </span>
                          </div>
                        </li>
                      );
                    })}
                  </ol>
                )}
                {silent.length > 0 && tally.rows.length > 0 && (
                  <p className="mt-2 flex flex-wrap items-center gap-1 text-[12.5px] text-dim">
                    Didn&apos;t vote:
                    {silent.map((p) => (
                      <span key={p.userId} title={p.name}>
                        <PersonDot p={p} size={18} />
                      </span>
                    ))}
                  </p>
                )}
              </div>
            )}
          </div>
          {canvasId && (
            <div>
              <DrawingCard
                canvasId={canvasId}
                conn={conn}
                me={me}
                person={person}
                room={room}
                title="Your drawing together"
                still
                timelapse="Your drawing together"
              />
            </div>
          )}
        </div>
        <div className="mt-6 flex flex-wrap justify-center gap-2">
          <PlayAgain conn={conn} room={room} me={me} />
          <HomeLink />
        </div>
      </section>
    </GameScreen>
  );
}
