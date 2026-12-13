"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Check, Timer } from "lucide-react";
import { buttonClasses } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { useToast } from "@/components/ui/toast";
import { ApiError } from "@/lib/api/errors";
import type { RoomConnection, RoomSnapshot } from "@/lib/rooms/connection";
import type { RoomDTO, RoomParticipantDTO } from "@/lib/rooms/schemas";
import { cn } from "@/lib/utils";
import { MODE_COPY, ModeArt } from "@/components/rooms/mode-art";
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
  return (
    <p
      className={cn(
        "inline-flex items-center gap-2 rounded-full py-1 pr-3 pl-1 text-[13px] font-bold",
        MODE_COPY[room.mode].bg,
      )}
    >
      <span className="w-9">
        <ModeArt mode={room.mode} />
      </span>
      {MODE_COPY[room.mode].title}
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
}: {
  canvasId: string;
  conn: RoomConnection;
  me: Me;
  person: Person;
  room: RoomDTO;
  title?: React.ReactNode;
  className?: string;
  testId?: string;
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
        <MiniCanvas key={canvasId} canvasId={canvasId} conn={conn} me={me} person={person} />
      </div>
    </figure>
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

export function HomeLink() {
  return (
    <Link href="/canvas" className={buttonClasses({ variant: "secondary" })}>
      Back to your canvases
    </Link>
  );
}
