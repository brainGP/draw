"use client";

import { TimelapseButton, timelapseArtists } from "@/components/rooms/timelapse";
import Link from "@/components/i18n/link";
import { useCallback, useEffect, useState } from "react";
import { Check, Handshake, RotateCcw, Star, Timer, Trophy, X } from "lucide-react";
import { buttonClasses } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { useToast } from "@/components/ui/toast";
import { ApiError } from "@/lib/api/errors";
import type { RoomConnection, RoomSnapshot } from "@/lib/rooms/connection";
import type { RoomDTO, RoomParticipantDTO } from "@/lib/rooms/schemas";
import { cn } from "@/lib/utils";
import type { Tone } from "@/lib/games/outcome";
import { MODE_TINT, ModeArt } from "@/components/rooms/mode-art";
import { useMessages } from "@/lib/i18n/client";
import { fmtClock, MiniCanvas, RoomBar, useNow, type Me } from "@/components/rooms/room-view";
import { BattleRoom } from "./battle-room";
import { ImpostorRoom } from "./impostor-room";
import { TelephoneRoom } from "./telephone-room";

export type Person = (id: string) => { name: string; color: string } | null;
export type GameProps = { conn: RoomConnection; snap: RoomSnapshot; me: Me; person: Person };

/** A started party game: each game shows its own phases. */
export function GameRoom(props: GameProps) {
  const { room } = props.snap;
  if (!room.game) {
    return (
      <main className="flex min-h-dvh items-center justify-center bg-daylight">
        <Spinner size={22} label="Loading the game" />
      </main>
    );
  }
  if (room.mode === "battle") return <BattleRoom {...props} />;
  if (room.mode === "impostor") return <ImpostorRoom {...props} />;
  return <TelephoneRoom {...props} />;
}

/* ------------------------------------------------------------- actions */

/** Sends a game move; problems show as a toast. Returns whether it worked. */
export function useGameAct(conn: RoomConnection) {
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const act = useCallback(
    async (body: { action: string; [k: string]: unknown }, quiet = false) => {
      setBusy(body.action);
      try {
        await conn.act(body);
        return true;
      } catch (err) {
        if (!quiet)
          toast.error(err instanceof ApiError ? err.message : "That didn't work. Try again.");
        return false;
      } finally {
        setBusy(null);
      }
    },
    [conn, toast],
  );
  return { act, busy };
}

/* ------------------------------------------------------------- clock */

/** Time left in the current phase (server clock). At 0:00 asks the server to move on. */
export function usePhaseLeft(conn: RoomConnection, room: RoomDTO): number | null {
  const now = useNow(conn);
  const g = room.game;
  const ends = g?.phaseEndsAt ? Date.parse(g.phaseEndsAt) : null;
  const left = ends === null ? null : ends - now;
  const key = `${g?.phase}:${g?.step}`;
  // Depends on "time's up", not on the time left: that changes 4× a second, and each change
  // would cancel the pending request. Asks again every few seconds until the phase moves
  // (a request that lands a moment early changes nothing).
  const due = left !== null && left <= 0 && room.status === "live";
  useEffect(() => {
    if (!due) return;
    let t: ReturnType<typeof setTimeout>;
    const ask = () => {
      void conn.act({ action: "tick" }).catch(() => {});
      t = setTimeout(ask, 3_000);
    };
    // Whoever asks first moves it; a little jitter spreads the requests.
    t = setTimeout(ask, 150 + Math.random() * 500);
    return () => clearTimeout(t);
  }, [due, key, conn]);
  return left;
}

export function PhaseClock({
  conn,
  room,
  className,
}: {
  conn: RoomConnection;
  room: RoomDTO;
  className?: string;
}) {
  const left = usePhaseLeft(conn, room);
  if (left === null) return null;
  const warn = left <= 10_000;
  return (
    <span
      role="timer"
      aria-label={`${fmtClock(left)} left`}
      data-testid="game-clock"
      className={cn(
        "inline-flex h-9 items-center gap-1.5 rounded-full px-3.5 text-[14px] font-bold tabular-nums",
        warn ? "animate-pulse bg-tangerine text-midnight" : "bg-sunshine text-midnight",
        className,
      )}
    >
      <Timer size={14} aria-hidden />
      {fmtClock(left)}
    </span>
  );
}

/* ------------------------------------------------------------- layout */

/**
 * A game screen without a canvas (reveals, votes, results): the room bar on top, then a
 * card. `phaseKey` changes replay the entrance animation, so each phase arrives smoothly.
 */
export function GameScreen({
  conn,
  snap,
  me,
  phaseKey,
  children,
  wide = false,
}: {
  conn: RoomConnection;
  snap: RoomSnapshot;
  me: Me;
  phaseKey: string;
  children: React.ReactNode;
  wide?: boolean;
}) {
  return (
    <main className="min-h-dvh bg-daylight px-3 py-4 sm:px-6 sm:py-6" data-testid="game-screen">
      <div className="flex justify-center">
        <RoomBar conn={conn} snap={snap} me={me} />
      </div>
      <div
        key={phaseKey}
        className={cn("mx-auto mt-5 w-full", wide ? "max-w-5xl" : "max-w-2xl")}
        style={{ animation: "dialog-in 380ms cubic-bezier(.2,.9,.3,1) both" }}
      >
        {children}
      </div>
    </main>
  );
}

/** The game's name and sticker, small, for the top of a game card. */
export function GameTag({ room }: { room: RoomDTO }) {
  const modes = useMessages().modes;
  return (
    <p
      className={cn(
        "inline-flex items-center gap-2 rounded-full py-1 pr-3 pl-1 text-[13px] font-bold",
        MODE_TINT[room.mode],
      )}
    >
      <span className="w-9">
        <ModeArt mode={room.mode} />
      </span>
      {modes[room.mode].title}
    </p>
  );
}

/**
 * The strip under the room bar while drawing: what to draw, the clock, and Done. It sits in
 * the workspace's bar slot, so it never covers the tools.
 */
export function GameBanner({
  conn,
  room,
  label,
  text,
  done,
  onDone,
  doneLabel = "I'm done",
  children,
}: {
  conn: RoomConnection;
  room: RoomDTO;
  label: string;
  text: string | null;
  done?: boolean;
  onDone?: () => void;
  doneLabel?: string;
  children?: React.ReactNode;
}) {
  const players = room.participants.length;
  const finished = room.game?.done.length ?? 0;
  return (
    <div
      className="pointer-events-auto mt-2 flex max-w-full flex-wrap items-center justify-center gap-2 rounded-[22px] bg-paper p-1.5 pl-4 shadow-[0_8px_24px_-12px_rgba(16,16,20,0.35)]"
      data-testid="game-banner"
      style={{ animation: "pop-in 260ms ease-out both" }}
    >
      <p className="min-w-0 text-[14px]">
        <span className="font-semibold text-dim">{label} </span>
        {text !== null && (
          <span className="font-bold" data-testid="game-prompt">
            {text}
          </span>
        )}
      </p>
      {children}
      <PhaseClock conn={conn} room={room} />
      {onDone &&
        (done ? (
          <span className="inline-flex h-9 items-center gap-1.5 rounded-full bg-grass/30 px-3.5 text-[13px] font-bold">
            <Check size={14} aria-hidden /> Done · {finished}/{players}
          </span>
        ) : (
          <button
            type="button"
            onClick={onDone}
            className={buttonClasses({ size: "sm", className: "h-9" })}
            data-testid="game-done"
          >
            {doneLabel}
          </button>
        ))}
    </div>
  );
}

/** Someone's drawing, small and live, in a card with their name. */
export function DrawingCard({
  canvasId,
  conn,
  me,
  person,
  room,
  title,
  className,
  testId,
  budgeted = false,
  still = false,
  timelapse,
}: {
  canvasId: string;
  conn: RoomConnection;
  me: Me;
  person: Person;
  room: RoomDTO;
  /** A fixed picture (results): no panning or zooming; the page scrolls over it. */
  still?: boolean;
  title?: React.ReactNode;
  className?: string;
  testId?: string;
  /** One of many on screen: share the page's WebGL budget (see MiniCanvas). */
  budgeted?: boolean;
  /** Results: a Timelapse button on the picture; this names it ("Ada's drawing"). */
  timelapse?: string;
}) {
  return (
    <figure
      className={cn("mx-auto w-full rounded-card bg-paper p-2", className)}
      // At most about half the screen tall (keeps the answer box in view), same shape.
      style={{
        maxWidth: `calc(52vh * ${room.settings.canvasWidth / room.settings.canvasHeight} + 1rem)`,
      }}
      data-testid={testId}
    >
      {title && <figcaption className="px-2 pt-0.5 pb-2 text-[13px] font-bold">{title}</figcaption>}
      <div
        className="relative overflow-hidden rounded-[18px] bg-[#e9e9f1]"
        style={{ aspectRatio: `${room.settings.canvasWidth} / ${room.settings.canvasHeight}` }}
      >
        <MiniCanvas
          key={canvasId}
          canvasId={canvasId}
          conn={conn}
          me={me}
          person={person}
          budgeted={budgeted}
          maxDpr={budgeted ? 1 : undefined}
          still={still}
        />
        {timelapse && (
          <TimelapseButton
            look="overlay"
            canvasId={canvasId}
            title={timelapse}
            artists={timelapseArtists(room)}
            className="absolute right-2 bottom-2"
          />
        )}
      </div>
    </figure>
  );
}

/** A small drawing preview for long lists (16 players): budgeted, low pixel ratio. */
export function Thumb({
  canvasId,
  conn,
  me,
  person,
  room,
  className,
}: {
  canvasId: string;
  conn: RoomConnection;
  me: Me;
  person: Person;
  room: RoomDTO;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "relative block shrink-0 overflow-hidden rounded-[12px] bg-[#e9e9f1]",
        className,
      )}
      style={{ aspectRatio: `${room.settings.canvasWidth} / ${room.settings.canvasHeight}` }}
    >
      <MiniCanvas
        canvasId={canvasId}
        conn={conn}
        me={me}
        person={person}
        budgeted
        maxDpr={1}
        still
      />
    </span>
  );
}

/**
 * Win, lose or tie, in one colour language across the games: green, red and yellow (text
 * stays dark on the light tints; the solid circle carries the icon).
 */
export const TONE_STYLE: Record<
  Tone,
  { panel: string; solid: string; text: string; icon: typeof Trophy; label: string }
> = {
  win: {
    panel: "bg-grass/25",
    solid: "bg-grass text-midnight",
    text: "text-success",
    icon: Trophy,
    label: "Win",
  },
  lose: {
    panel: "bg-danger/10",
    solid: "bg-danger text-paper",
    text: "text-danger",
    icon: X,
    label: "Lose",
  },
  tie: {
    panel: "bg-sunshine/45",
    solid: "bg-sunshine text-midnight",
    text: "text-midnight",
    icon: Handshake,
    label: "Tie",
  },
};

/** The big "You won!" / "You lose" / "It's a tie" panel at the top of a results screen. */
export function OutcomeBanner({
  tone,
  title,
  detail,
  delay = 0,
  className,
}: {
  tone: Tone;
  title: React.ReactNode;
  detail?: React.ReactNode;
  delay?: number;
  className?: string;
}) {
  const t = TONE_STYLE[tone];
  const Icon = t.icon;
  return (
    <div
      className={cn(
        "game-zoom flex items-center gap-3 rounded-[26px] p-3 pr-5 text-left sm:gap-4",
        t.panel,
        className,
      )}
      style={{ "--d": `${delay}ms` } as React.CSSProperties}
      data-testid="outcome"
      data-tone={tone}
    >
      <span
        className={cn(
          "flex size-12 shrink-0 items-center justify-center rounded-full sm:size-14",
          t.solid,
        )}
        aria-hidden
      >
        <Icon size={26} strokeWidth={2.5} />
      </span>
      <span className="min-w-0">
        <span
          className={cn("block text-[20px] leading-tight font-extrabold sm:text-[24px]", t.text)}
        >
          {title}
        </span>
        {detail && <span className="mt-0.5 block text-[14px] text-dim">{detail}</span>}
      </span>
    </div>
  );
}

/** A small coloured label in the same language ("Tie", "Impostor", "Caught"). */
export function ToneChip({
  tone,
  children,
  className,
}: {
  tone: Tone;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[11px] font-extrabold tracking-wide uppercase",
        TONE_STYLE[tone].solid,
        className,
      )}
    >
      {children}
    </span>
  );
}

/** Average stars as a bar (0 to 5) and the number. */
export function StarBar({ average, votes }: { average: number; votes: number }) {
  return (
    <span className="flex items-center gap-2 text-[12.5px] text-dim tabular-nums">
      <span
        className="relative h-1.5 w-full max-w-28 overflow-hidden rounded-full bg-paper"
        aria-hidden
      >
        <span
          className="absolute inset-y-0 left-0 rounded-full bg-sunshine"
          style={{ width: `${(Math.max(0, Math.min(5, average)) / 5) * 100}%` }}
        />
      </span>
      <span className="flex shrink-0 items-center gap-0.5">
        <Star size={12} className="fill-current" aria-hidden />
        {average.toFixed(1)}
        <span className="sr-only"> stars</span>
        <span>
          {" "}
          · {votes} vote{votes === 1 ? "" : "s"}
        </span>
      </span>
    </span>
  );
}

/** A participant's coloured initial (or photo). */
export function PersonDot({ p, size = 32 }: { p: RoomParticipantDTO | undefined; size?: number }) {
  return (
    <span
      className="inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full border-2 border-paper font-bold text-midnight"
      style={{ background: p?.color ?? "#ccc", width: size, height: size, fontSize: size * 0.4 }}
      aria-hidden
    >
      {p?.image ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={p.image} alt="" referrerPolicy="no-referrer" className="size-full object-cover" />
      ) : (
        (p?.name ?? "?").slice(0, 1).toUpperCase()
      )}
    </span>
  );
}

export function participant(room: RoomDTO, userId: string | null | undefined) {
  return room.participants.find((p) => p.userId === userId);
}

/** "Waiting for 2 more…" under a finished move. */
export function WaitingFor({ room, label }: { room: RoomDTO; label?: string }) {
  const left = room.participants.length - (room.game?.done.length ?? 0);
  return (
    <p className="mt-4 flex items-center justify-center gap-2 text-[14px] font-semibold text-dim">
      <Spinner size={14} />
      {label ?? (left > 0 ? `Waiting for ${left} more…` : "Moving on…")}
    </p>
  );
}

/**
 * Once a game is over: the host takes everyone back to the waiting room for another game in
 * the same room (same people, same code); the others see that they're waiting for it.
 */
export function PlayAgain({
  conn,
  room,
  me,
}: {
  conn: RoomConnection;
  room: RoomDTO;
  me: { id: string };
}) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  if (room.status !== "ended") return null;
  const host = room.participants.find((p) => p.userId === room.hostId);
  if (room.hostId !== me.id)
    return (
      <p className="self-center text-[14px] font-semibold text-dim" data-testid="again-wait">
        {host ? `${host.name} can start another game here.` : null}
      </p>
    );
  return (
    <button
      type="button"
      data-testid="play-again"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        try {
          await conn.act({ action: "again" });
        } catch (err) {
          toast.error(err instanceof ApiError ? err.message : "That didn't work. Try again.");
          setBusy(false);
        }
      }}
      className={buttonClasses({ variant: "primary" })}
    >
      {busy ? <Spinner size={16} /> : <RotateCcw size={16} aria-hidden />} Play again
    </button>
  );
}

export function HomeLink() {
  return (
    <Link href="/canvas" className={buttonClasses({ variant: "secondary" })}>
      Back to your canvases
    </Link>
  );
}
