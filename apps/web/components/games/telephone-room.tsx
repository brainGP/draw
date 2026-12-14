"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowRight, ChevronLeft, ChevronRight, Lightbulb, Pencil, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/field";
import { headingClasses } from "@/components/ui/typography";
import { TELEPHONE_TEXT_MAX } from "@/lib/games/game";
import { randomIdea } from "@/lib/games/words";
import type { GameDTO, RoomDTO } from "@/lib/rooms/schemas";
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
  useGameAct,
  WaitingFor,
  type GameProps,
} from "./game-room";
import { iconButtonClasses } from "@/components/ui/icon-button";
import { chainVerdict, VERDICT_TONE } from "@/lib/games/outcome";

type Book = GameDTO["books"][number];

/** First sentence and last written guess of a chain, and whether it survived. */
function verdictOf(book: Book | undefined) {
  const first = book?.entries.find((e) => e.step === 0)?.text ?? null;
  const last = [...(book?.entries ?? [])].reverse().find((e) => e.step > 0 && !e.canvasId);
  const verdict = last ? chainVerdict(first, last.text) : null;
  return { first, last: last?.text ?? null, verdict };
}

const VERDICT_TITLE = {
  match: "Made it through!",
  close: "Close!",
  lost: "Lost on the way",
} as const;

/** "Started as … / Ended as …", coloured by how well the sentence survived. */
function ChainVerdict({ book, delay = 0 }: { book: Book | undefined; delay?: number }) {
  const { first, last, verdict } = verdictOf(book);
  if (!verdict) return null;
  return (
    <OutcomeBanner
      tone={VERDICT_TONE[verdict]}
      delay={delay}
      title={VERDICT_TITLE[verdict]}
      detail={
        <span className="mt-1 grid gap-0.5 sm:grid-cols-[auto_1fr] sm:gap-x-2">
          <span className="font-semibold">Started as</span>
          <span className="text-fg">“{first}”</span>
          <span className="font-semibold">Ended as</span>
          <span className="text-fg">{last ? `“${last}”` : "(nothing)"}</span>
        </span>
      }
    />
  );
}

export function TelephoneRoom(props: GameProps) {
  const { conn, snap, me, person } = props;
  const { room } = snap;
  const g = room.game!;
  const { act } = useGameAct(conn);
  if (g.phase === "results" || room.status === "ended") return <TelephoneBooks {...props} />;
  if (g.phase === "reveal") return <TelephoneReveal {...props} />;
  const task = g.task;
  if (!task) {
    return (
      <GameScreen conn={conn} snap={snap} me={me} phaseKey={`wait:${g.step}`}>
        <section className="rounded-slab bg-paper p-8 text-center">
          <WaitingFor room={room} label="Waiting for the next step…" />
        </section>
      </GameScreen>
    );
  }
  if (task.kind === "draw" && task.canvasId) {
    return (
      <RoomCanvas
        key={task.canvasId}
        canvasId={task.canvasId}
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
              label="Draw this:"
              text={task.prompt ? `“${task.prompt}”` : "(they wrote nothing: draw anything!)"}
              done={g.done.includes(me.id)}
              onDone={() => void act({ action: "done" })}
            >
              <StepCount g={g} />
            </GameBanner>
          </div>
        }
      />
    );
  }
  return <TelephoneText key={`${g.step}`} {...props} />;
}

function StepCount({ g }: { g: GameDTO }) {
  return (
    <span className="text-[13px] font-semibold text-dim tabular-nums">
      Step {g.step + 1} of {g.totalSteps}
    </span>
  );
}

/** Write a sentence (first step) or say what a drawing is (guess steps). */
function TelephoneText({ conn, snap, me, person }: GameProps) {
  const { room } = snap;
  const g = room.game!;
  const task = g.task!;
  const { act, busy } = useGameAct(conn);
  const [draft, setDraft] = useState(task.text ?? "");
  const [editing, setEditing] = useState(!g.done.includes(me.id));
  const [sentText, setSentText] = useState<string | null>(task.text);
  const writing = task.kind === "write";

  const send = async (quiet = false) => {
    const text = draft.trim();
    const ok = await act({ action: "submit", text }, quiet);
    if (ok) {
      setSentText(text);
      setEditing(false);
    }
  };

  // At the bell, whatever is typed is sent (the server still takes it for a moment).
  const latest = useRef({ draft, sentText, send });
  useEffect(() => {
    latest.current = { draft, sentText, send };
  });
  useEffect(() => {
    if (!g.phaseEndsAt) return;
    const ms = Date.parse(g.phaseEndsAt) - conn.now() - 700;
    const t = setTimeout(
      () => {
        const { draft: d, sentText: was, send: go } = latest.current;
        if (d.trim() && d.trim() !== was) void go(true);
      },
      Math.max(0, ms),
    );
    return () => clearTimeout(t);
  }, [g.phaseEndsAt, conn]);

  return (
    <GameScreen conn={conn} snap={snap} me={me} phaseKey={`text:${g.step}`}>
      <section
        className="rounded-slab bg-paper p-5 sm:p-8"
        data-testid="telephone-text"
        data-kind={task.kind}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <GameTag room={room} />
          <span className="flex items-center gap-2">
            <StepCount g={g} />
            <PhaseClock conn={conn} room={room} />
          </span>
        </div>
        <h1 className={headingClasses("title", "mt-4")}>
          {writing ? "Write something to draw" : "What is this drawing?"}
        </h1>
        <p className="text-[14px] text-dim">
          {writing
            ? "A short, silly sentence works best. Someone will have to draw it!"
            : "Describe it in a sentence. The next person will draw what you write."}
        </p>
        {!writing && task.promptCanvasId && (
          <div className="settle-in mt-4">
            <DrawingCard
              canvasId={task.promptCanvasId}
              conn={conn}
              me={me}
              person={person}
              room={room}
              testId="guess-drawing"
            />
          </div>
        )}
        {!writing && !task.promptCanvasId && (
          <p className="mt-4 rounded-card bg-daylight p-6 text-center text-[14px] text-dim">
            Nothing was drawn here. Make something up!
          </p>
        )}

        {editing ? (
          <form
            className="mt-5 flex flex-col gap-2 sm:flex-row"
            onSubmit={(e) => {
              e.preventDefault();
              if (draft.trim()) void send();
            }}
          >
            <Input
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder={writing ? "A cat riding a skateboard" : "I think it's…"}
              maxLength={TELEPHONE_TEXT_MAX}
              autoFocus
              aria-label={writing ? "Your sentence" : "Your guess"}
              data-testid="telephone-input"
            />
            <div className="flex shrink-0 gap-2">
              {writing && (
                <Button
                  variant="secondary"
                  onClick={() => setDraft(randomIdea(room.settings.categories))}
                  aria-label="Give me an idea"
                  title="Give me an idea"
                >
                  <Lightbulb size={16} aria-hidden />
                  <span className="sm:hidden">Idea</span>
                </Button>
              )}
              <Button
                type="submit"
                disabled={busy !== null || !draft.trim()}
                data-testid="telephone-send"
              >
                <Send size={16} aria-hidden /> Send
              </Button>
            </div>
          </form>
        ) : (
          <div className="settle-in mt-5 flex items-center gap-3 rounded-[20px] bg-grass/20 p-3">
            <p className="min-w-0 flex-1 text-[15px] font-semibold">“{sentText}”</p>
            <Button variant="paper" size="sm" onClick={() => setEditing(true)}>
              <Pencil size={14} aria-hidden /> Edit
            </Button>
          </div>
        )}
        {!editing && <WaitingFor room={room} />}
      </section>
    </GameScreen>
  );
}

/** One step of a chain: a sentence bubble or a drawing. */
function ChainEntry({
  entry,
  room,
  props,
  index,
}: {
  entry: GameDTO["books"][number]["entries"][number];
  room: RoomDTO;
  props: GameProps;
  index: number;
}) {
  const who = participant(room, entry.by);
  const verb = entry.step === 0 ? "wrote" : entry.canvasId ? "drew" : "guessed";
  if (entry.canvasId) {
    return (
      <li className="game-flip" style={{ "--d": `${index * 60}ms` } as React.CSSProperties}>
        <DrawingCard
          canvasId={entry.canvasId}
          conn={props.conn}
          me={props.me}
          person={props.person}
          room={room}
          className="bg-daylight"
          still
          // A long chain (16 players) has ~8 drawings: share the page's WebGL budget.
          budgeted
          timelapse={`${who?.name ?? "Someone"}'s drawing`}
          title={
            <span className="flex items-center gap-2">
              <PersonDot p={who} size={22} /> {who?.name} {verb}
            </span>
          }
        />
      </li>
    );
  }
  return (
    <li className="game-zoom" style={{ "--d": `${index * 60}ms` } as React.CSSProperties}>
      <div className="flex items-start gap-2">
        <PersonDot p={who} size={30} />
        <div className="min-w-0 rounded-[20px] rounded-tl-md bg-daylight px-4 py-2.5">
          <p className="text-[12px] font-semibold text-dim">
            {who?.name} {verb}
          </p>
          <p className={cn("text-[17px] font-bold", !entry.text && "font-normal text-dim italic")}>
            {entry.text ? `“${entry.text}”` : "(nothing)"}
          </p>
        </div>
      </div>
    </li>
  );
}

/** The host shows each chain, step by step, to everyone at once. */
function TelephoneReveal(props: GameProps) {
  const { conn, snap, me } = props;
  const { room } = snap;
  const g = room.game!;
  const { act, busy } = useGameAct(conn);
  const isHost = room.hostId === me.id;
  const book = g.books[g.books.length - 1];
  const starter = participant(room, book?.starter);
  const lastStep = g.revealStep >= g.totalSteps - 1;
  const lastBook = g.revealBook >= room.participants.length - 1;
  const end = useRef<HTMLLIElement>(null);
  useEffect(() => {
    end.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [g.revealBook, g.revealStep]);
  return (
    <GameScreen conn={conn} snap={snap} me={me} phaseKey={`reveal:${g.revealBook}`}>
      <section className="rounded-slab bg-paper p-5 sm:p-8" data-testid="telephone-reveal">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <GameTag room={room} />
          <span className="text-[13px] font-semibold text-dim tabular-nums">
            Chain {g.revealBook + 1} of {room.participants.length}
          </span>
        </div>
        <h1 className={headingClasses("title", "mt-4 flex items-center gap-2")}>
          <PersonDot p={starter} size={30} />
          {starter?.name}&apos;s chain
        </h1>
        <ol className="mt-5 space-y-4">
          {/* Stable keys: shown steps stay put, only the newest one animates in. */}
          {book?.entries.map((e) => (
            <ChainEntry
              key={`${book.book}:${e.step}`}
              entry={e}
              room={room}
              props={props}
              index={0}
            />
          ))}
          {lastStep && (
            <li>
              <ChainVerdict book={book} delay={150} />
            </li>
          )}
          <li ref={end} aria-hidden />
        </ol>
        <div className="mt-6 flex justify-center">
          {isHost ? (
            <Button
              size="lg"
              disabled={busy !== null}
              onClick={() => void act({ action: "reveal-next" })}
              data-testid="reveal-next"
            >
              {!lastStep ? "Show the next step" : !lastBook ? "Next chain" : "Finish"}
            </Button>
          ) : (
            <p className="rounded-full bg-daylight px-5 py-3 text-[14px] font-semibold text-dim">
              The host is showing the chains
            </p>
          )}
        </div>
      </section>
    </GameScreen>
  );
}

/** At the end: every chain, one at a time (each drawing is a live canvas). */
function TelephoneBooks(props: GameProps) {
  const { conn, snap, me } = props;
  const { room } = snap;
  const g = room.game!;
  const [index, setIndex] = useState(0);
  const count = g.books.length;
  const at = Math.min(index, count - 1);
  const book = g.books[at];
  const verdicts = g.books.map((b) => verdictOf(b).verdict);
  const tally = (v: "match" | "close" | "lost") => verdicts.filter((x) => x === v).length;
  const tabs = useRef<HTMLDivElement>(null);
  const go = (i: number) => {
    const next = (i + count) % count;
    setIndex(next);
    tabs.current
      ?.querySelectorAll<HTMLElement>('[role="tab"]')
      [next]?.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" });
  };
  const starter = participant(room, book?.starter);
  return (
    <GameScreen conn={conn} snap={snap} me={me} phaseKey="results">
      <section className="rounded-slab bg-paper p-5 sm:p-8" data-testid="telephone-results">
        <GameTag room={room} />
        <h1 className={headingClasses("title", "mt-4")}>Every chain</h1>
        {/* How the chains went, at a glance. */}
        <div className="mt-3 flex flex-wrap gap-2 text-[13px] font-bold">
          {(["match", "close", "lost"] as const).map((v) => (
            <span
              key={v}
              className={cn(
                "flex items-center gap-1.5 rounded-full py-1 pr-3 pl-1",
                TONE_STYLE[VERDICT_TONE[v]].panel,
              )}
            >
              <span
                className={cn(
                  "flex size-6 items-center justify-center rounded-full text-[12px] tabular-nums",
                  TONE_STYLE[VERDICT_TONE[v]].solid,
                )}
              >
                {tally(v)}
              </span>
              {v === "match" ? "made it" : v === "close" ? "close" : "lost on the way"}
            </span>
          ))}
        </div>

        {/* Pick a chain: arrows, and one chip per chain (scrolls sideways with 16). */}
        <div className="mt-4 flex items-center gap-2">
          <button
            type="button"
            aria-label="Previous chain"
            onClick={() => go(at - 1)}
            className={cn(iconButtonClasses(), "shrink-0 bg-daylight")}
          >
            <ChevronLeft size={18} />
          </button>
          <div
            ref={tabs}
            className="flex min-w-0 flex-1 [scrollbar-width:thin] gap-1.5 overflow-x-auto pb-1"
            role="tablist"
            aria-label="Chains"
          >
            {g.books.map((b, i) => {
              const p = participant(room, b.starter);
              const v = verdicts[i];
              return (
                <button
                  key={b.book}
                  type="button"
                  role="tab"
                  aria-selected={i === at}
                  onClick={() => go(i)}
                  className={cn(
                    "flex shrink-0 items-center gap-1.5 rounded-full py-1 pr-3 pl-1 text-[13px] font-semibold whitespace-nowrap",
                    i === at ? "bg-midnight text-paper" : "bg-daylight hover:bg-elev",
                  )}
                >
                  <PersonDot p={p} size={22} />
                  {p?.name}
                  {v && (
                    <span
                      className={cn("size-2.5 rounded-full", TONE_STYLE[VERDICT_TONE[v]].solid)}
                      aria-label={VERDICT_TITLE[v]}
                    />
                  )}
                </button>
              );
            })}
          </div>
          <button
            type="button"
            aria-label="Next chain"
            onClick={() => go(at + 1)}
            className={cn(iconButtonClasses(), "shrink-0 bg-daylight")}
          >
            <ChevronRight size={18} />
          </button>
        </div>

        {book && (
          <div key={book.book}>
            <p className="mt-5 flex items-center gap-2 text-[15px] font-extrabold">
              <PersonDot p={starter} size={26} />
              {starter?.name}&apos;s chain
              <span className="ml-auto text-[13px] font-semibold text-dim tabular-nums">
                {at + 1} of {count}
              </span>
            </p>
            <div className="mt-3">
              <ChainVerdict book={book} />
            </div>
            <ol className="mt-5 space-y-4">
              {book.entries.map((e, i) => (
                <ChainEntry key={e.step} entry={e} room={room} props={props} index={i} />
              ))}
            </ol>
            {count > 1 && (
              <div className="mt-5 flex justify-end">
                <button
                  type="button"
                  onClick={() => go(at + 1)}
                  className="inline-flex items-center gap-1.5 rounded-full bg-daylight px-4 py-2 text-[14px] font-bold hover:bg-elev"
                >
                  {at + 1 < count
                    ? `Next: ${participant(room, g.books[at + 1]?.starter)?.name}'s chain`
                    : "Back to the first chain"}
                  <ArrowRight size={16} aria-hidden />
                </button>
              </div>
            )}
          </div>
        )}
        <div className="mt-8 flex flex-wrap justify-center gap-2">
          <PlayAgain conn={conn} room={room} me={me} />
          <HomeLink />
        </div>
      </section>
    </GameScreen>
  );
}
