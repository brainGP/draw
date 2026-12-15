"use client";

import { useEffect, useRef, useState } from "react";
import { Check, Drama, Paintbrush, Search } from "lucide-react";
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
import { impostorTone } from "@/lib/games/outcome";
import { TieArt } from "@/components/rooms/mode-art";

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
  if (g.phase === "tie") return <ImpostorTie {...props} />;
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
              {g.tieBreak === "draw" ? "One more round · " : ""}Turn{" "}
              {Math.min(g.step + 1, g.totalSteps)} of {g.totalSteps}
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
  const { act } = useGameAct(conn);
  const canvasId = room.participants[0]?.canvasId;
  const runoff = g.runoff;
  // Your pick shows the moment you tap; the server's copy takes over once it's saved (or
  // the tap is undone if it couldn't be). A new vote (a tie) starts with no pick.
  const round = runoff.join(",");
  const [tapped, setTapped] = useState<{ round: string; target: string } | null>(null);
  const saved = g.myVotes[0]?.target ?? null;
  const picked = tapped?.round === round ? tapped.target : saved;
  const vote = async (target: string) => {
    setTapped({ round, target });
    const ok = await act({ action: "vote", target });
    setTapped((t) => (t?.target === target ? null : t));
    if (!ok) setTapped(null);
  };
  const voted = new Set(g.done);
  const names = (ids: string[]) =>
    ids.map((id) => (id === me.id ? "you" : (participant(room, id)?.name ?? "someone")));
  return (
    <GameScreen
      conn={conn}
      snap={snap}
      me={me}
      phaseKey={runoff.length ? "vote-again" : "vote"}
      wide
    >
      <section
        className="grid gap-4 rounded-slab bg-paper p-4 sm:p-6 md:grid-cols-[1.3fr_1fr]"
        data-testid="impostor-vote"
        data-runoff={runoff.length ? "true" : "false"}
      >
        {canvasId && (
          <DrawingCard canvasId={canvasId} conn={conn} me={me} person={person} room={room} />
        )}
        <div>
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h1 className={headingClasses("title")}>
                {runoff.length ? "It's a tie! Vote again" : "Who's the impostor?"}
              </h1>
              <p className="mt-0.5 text-[14px] text-dim">
                {runoff.length
                  ? runoff.length === room.participants.length
                    ? "Everyone got a vote. Talk it over and pick again."
                    : `Between ${new Intl.ListFormat("en").format(names(runoff))}.`
                  : g.role === "impostor"
                    ? "Point at someone else. Nobody knows it's you… yet."
                    : "Tap who you think didn't know the word."}
              </p>
            </div>
            <PhaseClock conn={conn} room={room} />
          </div>
          {/* Everyone, like a meeting table: tap someone to vote; a sticker shows who has voted. */}
          <ul className="mt-4 space-y-1.5">
            {room.participants.map((p) => {
              const self = p.userId === me.id;
              const open = !self && (runoff.length === 0 || runoff.includes(p.userId));
              const mine = picked === p.userId;
              return (
                <li key={p.userId}>
                  <button
                    type="button"
                    disabled={!open}
                    aria-pressed={mine}
                    onClick={() => !mine && void vote(p.userId)}
                    data-testid={`accuse-${p.name}`}
                    className={cn(
                      "flex w-full items-center gap-3 rounded-full border-2 py-1.5 pr-3 pl-1.5 text-left text-[15px] font-semibold transition-[background-color,border-color,opacity] duration-150",
                      mine
                        ? "border-midnight bg-tangerine/30"
                        : "border-transparent bg-daylight enabled:hover:bg-elev",
                      !open && "opacity-50",
                    )}
                  >
                    <PersonDot p={p} size={34} />
                    <span className="min-w-0 flex-1 truncate">
                      {p.name}
                      {self && <span className="font-normal text-dim"> (you)</span>}
                    </span>
                    {mine && (
                      <span className="flex items-center gap-1 text-[12px] font-bold">
                        <Search size={14} aria-hidden /> Your vote
                      </span>
                    )}
                    {voted.has(p.userId) && (
                      <span
                        className="pop-in rounded-full bg-midnight px-2 py-0.5 text-[11px] font-bold text-paper"
                        data-testid="voted-badge"
                      >
                        Voted
                      </span>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
          <p className="mt-3 text-[13px] font-semibold text-dim tabular-nums">
            {voted.size} of {room.participants.length} voted
            {picked ? " · you can change your vote until time is up" : ""}
          </p>
        </div>
      </section>
    </GameScreen>
  );
}

/**
 * A tied vote: the tied people side by side, and everyone picks how to settle it: vote
 * again between them, or draw one more round first. Picks are open (faces under each
 * choice) and can change until everyone has picked or the clock runs out; the most picked
 * wins, and an even split means vote again.
 */
function ImpostorTie({ conn, snap, me }: GameProps) {
  const { room } = snap;
  const g = room.game!;
  const { act } = useGameAct(conn);
  const playing = room.participants.some((p) => p.userId === me.id);
  // Your pick shows the moment you tap; the server's copy takes over once it's saved.
  const [tapped, setTapped] = useState<"vote" | "draw" | null>(null);
  const saved = g.tieVotes.find((v) => v.by === me.id)?.choice ?? null;
  const mine = tapped ?? saved;
  const choose = async (choice: "vote" | "draw") => {
    setTapped(choice);
    await act({ action: "tie-break", choice });
    setTapped((t) => (t === choice ? null : t));
  };
  // Everyone else's picks, with yours where you just tapped.
  const picks = [
    ...g.tieVotes.filter((v) => v.by !== me.id),
    ...(mine ? [{ by: me.id, choice: mine }] : []),
  ];
  const voted = new Set(picks.map((v) => v.by));
  const waiting = room.participants.filter((p) => !voted.has(p.userId));
  const count = { vote: 0, draw: 0 };
  for (const v of picks) count[v.choice]++;
  const total = count.vote + count.draw;
  const options = [
    {
      choice: "vote" as const,
      title: "Vote now",
      detail: "Again, only between the tied players",
      tint: "bg-sky",
      soft: "bg-sky/20",
    },
    {
      choice: "draw" as const,
      title: "Draw another round",
      detail: "One more turn each, then everyone votes",
      tint: "bg-bubblegum",
      soft: "bg-bubblegum/20",
    },
  ];
  return (
    <GameScreen conn={conn} snap={snap} me={me} phaseKey="tie">
      <section className="rounded-slab bg-paper p-4 text-center sm:p-8" data-testid="impostor-tie">
        <div className="flex items-center justify-center gap-3">
          <h1 className={headingClasses("page", "game-zoom")}>It&apos;s a tie!</h1>
          <PhaseClock conn={conn} room={room} />
        </div>
        <div className="mt-3 flex flex-wrap items-start justify-center gap-3">
          {g.runoff.map((id, i) => {
            const p = participant(room, id);
            return (
              <div
                key={id}
                className="game-zoom flex w-20 flex-col items-center gap-1"
                style={{ "--d": `${150 + i * 90}ms` } as React.CSSProperties}
              >
                <PersonDot p={p} size={48} />
                <span className="max-w-full truncate text-[13px] font-bold">
                  {id === me.id ? "You" : (p?.name ?? "Someone")}
                </span>
              </div>
            );
          })}
        </div>

        {/* The ballot: two cards to vote on, each with its count and its voters. */}
        <h2 className="mt-6 text-[17px] font-extrabold">
          {playing ? "Cast your vote: what now?" : "Everyone's voting: what now?"}
        </h2>
        <div
          className="mx-auto mt-3 grid max-w-xl grid-cols-2 gap-2 sm:gap-3"
          role="group"
          aria-label="What now?"
        >
          {options.map(({ choice, title, detail, tint, soft }) => {
            const on = mine === choice;
            const who = picks.filter((v) => v.choice === choice);
            const n = count[choice];
            return (
              <button
                key={choice}
                type="button"
                disabled={!playing}
                aria-pressed={on}
                onClick={() => !on && void choose(choice)}
                data-testid={`tie-${choice}`}
                className={cn(
                  "relative flex flex-col overflow-hidden rounded-[24px] border-[3px] text-left transition-[transform,border-color,opacity] duration-150 enabled:active:scale-[0.97]",
                  on ? "border-midnight" : "border-transparent enabled:hover:-translate-y-0.5",
                  soft,
                )}
              >
                <span
                  className={cn(
                    "flex items-center justify-between gap-2 px-3 pt-3 pb-2.5 sm:px-4",
                    tint,
                  )}
                >
                  <span className="block w-[88px] shrink-0 sm:w-[112px]">
                    <TieArt choice={choice} />
                  </span>
                  <span className="flex flex-col items-end leading-none">
                    <span
                      key={n}
                      className={cn(
                        "text-[34px] font-extrabold tabular-nums",
                        n > 0 && "ballot-bump",
                      )}
                      data-testid={`tie-${choice}-count`}
                      data-count={n}
                    >
                      {n}
                    </span>
                    <span className="text-[11px] font-bold">{n === 1 ? "vote" : "votes"}</span>
                  </span>
                </span>
                <span className="flex flex-1 flex-col gap-2 px-3 pt-2.5 pb-3 sm:px-4">
                  <span>
                    <span className="block text-[15px] leading-tight font-extrabold sm:text-[16px]">
                      {title}
                    </span>
                    <span className="mt-0.5 block text-[12.5px] leading-snug text-dim">
                      {detail}
                    </span>
                  </span>
                  <span
                    className="flex min-h-7 flex-wrap items-center gap-0.5"
                    aria-label={`${n} voted for this`}
                  >
                    {who.map((v) => (
                      <span key={v.by} className="pop-in" title={participant(room, v.by)?.name}>
                        <PersonDot p={participant(room, v.by)} size={28} />
                      </span>
                    ))}
                  </span>
                  {playing && (
                    <span
                      className={cn(
                        "mt-auto flex h-10 items-center justify-center rounded-full text-[14px] font-extrabold",
                        on ? "bg-transparent" : "bg-midnight text-paper",
                      )}
                    >
                      {on ? (
                        <span className="ballot-stamp inline-flex items-center gap-1.5 rounded-xl border-[3px] border-midnight px-3 py-0.5 text-[13px] tracking-wide uppercase">
                          <Check size={16} strokeWidth={3} aria-hidden /> Your vote
                        </span>
                      ) : mine ? (
                        "Change to this"
                      ) : (
                        "Vote"
                      )}
                    </span>
                  )}
                </span>
              </button>
            );
          })}
        </div>

        {/* How it stands: the split, and who's still to vote. */}
        <div className="mx-auto mt-4 max-w-xl">
          <div className="flex h-3 overflow-hidden rounded-full bg-daylight" aria-hidden>
            {total > 0 && (
              <>
                <span
                  className="h-full bg-sky transition-[width] duration-300"
                  style={{ width: `${(count.vote / total) * 100}%` }}
                />
                <span
                  className="h-full bg-bubblegum transition-[width] duration-300"
                  style={{ width: `${(count.draw / total) * 100}%` }}
                />
              </>
            )}
          </div>
          <div className="mt-2 flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-[13px] font-semibold text-dim">
            <span className="tabular-nums">
              {total} of {room.participants.length} voted
            </span>
            {waiting.length > 0 && (
              <span className="flex items-center gap-1">
                · waiting for
                <span className="flex">
                  {waiting.map((p) => (
                    <span key={p.userId} title={p.name} className="-ml-1 opacity-60 first:ml-0">
                      <PersonDot p={p} size={22} />
                    </span>
                  ))}
                </span>
              </span>
            )}
          </div>
          <p className="mt-1 text-[12px] text-dim">Most votes wins. Even, or no votes: vote now.</p>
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

/** "magic carpet" → "Magic carpet". */
const capital = (w: string | null | undefined) => (w ? w[0].toUpperCase() + w.slice(1) : "");

function ImpostorResults({ conn, snap, me, person }: GameProps) {
  const { room } = snap;
  const g = room.game!;
  const r = g.results;
  const impostor = participant(room, r?.impostorId);
  const tone = impostorTone(r?.winner ?? null, g.role);
  const canvasId = room.participants[0]?.canvasId;
  const name = (id: string | null | undefined) =>
    id === me.id ? "You" : (participant(room, id)?.name ?? "Someone");
  const accusations = r?.accusations ?? [];
  const votesFor = (id: string) => accusations.filter((a) => a.target === id).map((a) => a.by);
  const voted = new Set(accusations.map((a) => a.by));
  const silent = room.participants.filter((p) => !voted.has(p.userId));
  const again = g.tieBreak !== null;
  const why = !r
    ? null
    : r.caught
      ? r.guessedRight
        ? `${name(r.impostorId)} got voted out, then guessed the word. Sneaky!`
        : r.guess
          ? `${name(r.impostorId)} got voted out and guessed “${r.guess}”: wrong.`
          : `${name(r.impostorId)} got voted out and didn't guess in time.`
      : r.accused
        ? `${name(r.accused)} got voted out, but knew the word.`
        : accusations.length
          ? g.tieBreak
            ? "Tied again, so nobody was voted out."
            : "A tie, so nobody was voted out."
          : "Nobody voted, so nobody was voted out.";

  return (
    <GameScreen conn={conn} snap={snap} me={me} phaseKey="results" wide>
      <section
        className="rounded-slab bg-paper p-4 sm:p-6"
        data-testid="impostor-results"
        data-winner={r?.winner ?? ""}
      >
        {/* The reveal: who it was, and the word. */}
        <div className="flex flex-col items-center text-center">
          <div className="game-zoom">
            <PersonDot p={impostor} size={84} />
          </div>
          <h1 className={headingClasses("page", "game-zoom mt-3")} data-testid="impostor-reveal">
            {r?.impostorId === me.id
              ? "You were the impostor"
              : `${impostor?.name ?? "Nobody"} was the impostor`}
          </h1>
          <p
            className="game-zoom mt-3 rounded-full bg-sunshine px-5 py-1.5 text-[22px] font-extrabold"
            style={{ "--d": "250ms" } as React.CSSProperties}
            data-testid="impostor-word-reveal"
          >
            {capital(r?.word ?? g.word)}
          </p>
          {tone && (
            <OutcomeBanner
              className="mt-5 w-full max-w-lg"
              delay={450}
              tone={tone}
              title={tone === "win" ? "You win!" : "You lose this time"}
              detail={why}
            />
          )}
          {!tone && why && <p className="mt-4 text-[14px] text-dim">{why}</p>}
        </div>

        <div className="mt-6 grid gap-4 md:grid-cols-2">
          {/* The votes, like the end of a meeting: everyone, and who voted for them. */}
          {r && (
            <div>
              <h2 className="mb-2 text-[15px] font-extrabold">
                {again ? "The second vote" : "The votes"}
              </h2>
              <ul className="space-y-1.5" data-testid="vote-tally">
                {room.participants.map((p, i) => {
                  const by = votesFor(p.userId);
                  const out = r.accused === p.userId;
                  const isImpostor = p.userId === r.impostorId;
                  return (
                    <li
                      key={p.userId}
                      className={cn(
                        "game-flip flex items-center gap-2 rounded-[20px] p-1.5 pr-3",
                        out
                          ? isImpostor
                            ? TONE_STYLE.win.panel
                            : TONE_STYLE.lose.panel
                          : "bg-daylight",
                      )}
                      // Capped: with 16 rows the last one would otherwise arrive ~1.7 s late.
                      style={{ "--d": `${600 + Math.min(i, 6) * 70}ms` } as React.CSSProperties}
                      data-testid={`tally-${p.userId}`}
                    >
                      <PersonDot p={p} size={32} />
                      <span className="min-w-0 truncate text-[14px] font-bold">
                        {p.name}
                        {p.userId === me.id && <span className="font-normal text-dim"> (you)</span>}
                      </span>
                      {isImpostor && <ToneChip tone="lose">Impostor</ToneChip>}
                      {out && <span className="text-[12px] font-bold text-dim">voted out</span>}
                      <span
                        className="ml-auto flex shrink-0 flex-wrap justify-end gap-0.5"
                        aria-label={
                          by.length
                            ? `Voted for by ${by.map((v) => participant(room, v)?.name).join(", ")}`
                            : "No votes"
                        }
                      >
                        {by.map((v) => (
                          <span key={v} title={participant(room, v)?.name}>
                            <PersonDot p={participant(room, v)} size={24} />
                          </span>
                        ))}
                      </span>
                    </li>
                  );
                })}
                {silent.length > 0 && (
                  <li className="flex items-center gap-2 rounded-[20px] p-1.5 pr-3 text-[13px] font-bold text-dim">
                    Didn&apos;t vote
                    <span className="ml-auto flex flex-wrap justify-end gap-0.5">
                      {silent.map((p) => (
                        <span key={p.userId} title={p.name}>
                          <PersonDot p={p} size={24} />
                        </span>
                      ))}
                    </span>
                  </li>
                )}
              </ul>
            </div>
          )}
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
