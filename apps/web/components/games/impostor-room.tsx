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
  participant,
  PersonDot,
  PhaseClock,
  useGameAct,
  type GameProps,
} from "./game-room";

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
  // After your one stroke the canvas locks until the next person's turn.
  const [sentStep, setSentStep] = useState(-1);
  const sent = sentStep === g.step;
  const drawer = participant(room, g.turnUserId);
  const lock = !myTurn
    ? `${drawer?.name ?? "Someone"} is drawing their stroke…`
    : sent
      ? "Nice stroke! Passing it on…"
      : null;
  if (!canvasId) return null;
  const round = Math.floor(g.step / Math.max(1, g.order.length)) + 1;
  const rounds = Math.max(1, g.totalSteps / Math.max(1, g.order.length));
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
              Round {round} of {rounds}
            </span>
          </GameBanner>
          <TurnStrip room={room} me={me.id} />
        </div>
      }
    >
      {(studio: Studio) => (
        <OneStroke
          studio={studio}
          active={myTurn && !sent}
          onStroke={() => {
            setSentStep(g.step);
            void act({ action: "done" }, true);
          }}
        />
      )}
    </RoomCanvas>
  );
}

/** Calls `onStroke` after your first stroke while `active` (then you wait for the others). */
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
function TurnStrip({ room, me }: { room: GameProps["snap"]["room"]; me: string }) {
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
          Your turn: one stroke!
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
  const iWon = r ? (g.role === "impostor") === !artistsWin : false;
  const canvasId = room.participants[0]?.canvasId;
  return (
    <GameScreen conn={conn} snap={snap} me={me} phaseKey="results" wide>
      <section
        className="grid gap-4 rounded-slab bg-paper p-4 sm:p-6 md:grid-cols-[1fr_1.2fr]"
        data-testid="impostor-results"
        data-winner={r?.winner ?? ""}
      >
        <div className="flex flex-col items-center justify-center text-center">
          <GameTag room={room} />
          {r?.winner ? (
            <>
              <p className="game-zoom mt-4 text-[15px] font-bold text-dim">
                {iWon ? "You win!" : "You lose this time"}
              </p>
              <h1
                className={headingClasses("page", "game-zoom mt-1")}
                style={{ "--d": "200ms" } as React.CSSProperties}
              >
                {artistsWin ? "The artists win!" : "The impostor wins!"}
              </h1>
            </>
          ) : (
            <h1 className={headingClasses("page", "mt-4")}>Game over</h1>
          )}
          <div
            className="game-flip mt-5 flex items-center gap-3 rounded-full bg-daylight py-1.5 pr-4 pl-1.5"
            style={{ "--d": "500ms" } as React.CSSProperties}
          >
            <PersonDot p={impostor} size={40} />
            <span className="text-left text-[14px]">
              <span className="block font-bold">{impostor?.name ?? "Nobody"}</span>
              <span className="text-dim">was the impostor</span>
            </span>
          </div>
          <p className="mt-4 text-[15px]">
            The word was <span className="font-extrabold">{r?.word ?? g.word}</span>
          </p>
          {r?.caught && (
            <p className="mt-1 text-[14px] text-dim">
              {r.guess
                ? `Their guess: “${r.guess}”, ${r.guessedRight ? "right! Sneaky." : "wrong."}`
                : "They didn't guess in time."}
            </p>
          )}
          {r && !r.caught && (
            <p className="mt-1 text-[14px] text-dim">
              {r.accused
                ? `You voted out ${participant(room, r.accused)?.name}, who knew the word.`
                : r.accusations.length
                  ? "The vote was a tie: nobody was caught."
                  : "Nobody voted, so nobody was caught."}
            </p>
          )}
          {r && r.accusations.length > 0 && (
            <ul className="mt-4 w-full max-w-xs space-y-1 text-left text-[13px]">
              {r.accusations.map((a) => (
                <li key={a.by} className="flex items-center gap-2">
                  <PersonDot p={participant(room, a.by)} size={20} />
                  <span className="truncate">{participant(room, a.by)?.name}</span>
                  <span className="text-dim">voted for</span>
                  <span className="truncate font-semibold">
                    {participant(room, a.target)?.name}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <div className="mt-6">
            <HomeLink />
          </div>
        </div>
        {canvasId && (
          <DrawingCard
            canvasId={canvasId}
            conn={conn}
            me={me}
            person={person}
            room={room}
            title="Your drawing together"
          />
        )}
      </section>
    </GameScreen>
  );
}
