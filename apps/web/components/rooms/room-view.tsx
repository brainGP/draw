"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import { DropdownMenu } from "radix-ui";
import {
  ArrowLeft,
  Check,
  Copy,
  Eye,
  Loader2,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  Pause,
  Play,
  SkipForward,
  Square,
  Timer,
  WifiOff,
} from "lucide-react";
import { buttonClasses } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { WorkspaceShell } from "@/components/workspace/workspace-shell";
import { menuContent, menuItem } from "@/components/workspace/panels";
import { ApiError } from "@/lib/api/errors";
import { Studio } from "@/lib/drawing/studio";
import type { ProjectDTO } from "@/lib/projects/schemas";
import { formatRoomCode } from "@/lib/rooms/codes";
import { roomsApi } from "@/lib/rooms/client";
import { RoomConnection, type RoomSnapshot } from "@/lib/rooms/connection";
import { assignedCanvas, canvasIndexFor } from "@/lib/rooms/schedule";
import type { RoomDTO, RoomParticipantDTO } from "@/lib/rooms/schemas";
import { cn } from "@/lib/utils";
import { LostArt } from "@/components/lost-art";
import { ModeArt, MODE_COPY } from "./mode-art";
import { WaitingRoom } from "./waiting-room";

export type Me = { id: string; name: string; image: string | null };

/** The relay schedule as the client sees it (server ids are strings already). */
function scheduleOf(room: RoomDTO) {
  return {
    mode: room.mode,
    status: room.status,
    participants: room.participants.map((p) => ({ userId: p.userId, canvasId: p.canvasId })),
    round: room.round,
    totalRounds: room.totalRounds,
    roundMs: room.settings.roundMinutes * 60_000,
    roundEndsAt: room.roundEndsAt ? Date.parse(room.roundEndsAt) : null,
  };
}

export function useRoom(conn: RoomConnection): RoomSnapshot {
  return useSyncExternalStore(conn.subscribe, conn.getSnapshot, conn.getSnapshot);
}

/** Ticks every `ms` while mounted (countdowns). */
function useNow(conn: RoomConnection, ms = 250) {
  const [now, setNow] = useState(() => conn.now());
  useEffect(() => {
    const t = setInterval(() => setNow(conn.now()), ms);
    return () => clearInterval(t);
  }, [conn, ms]);
  return now;
}

export function RoomNotFound() {
  return (
    <main className="flex min-h-dvh items-center justify-center bg-daylight p-4">
      <div className="max-w-md rounded-[32px] bg-paper p-8 text-center">
        <LostArt className="mx-auto mb-4 w-44" />
        <h1 className="text-2xl font-extrabold">No room with that code</h1>
        <p className="mt-2 text-[15px] text-dim">
          Check the code with your friend. Codes stop working when the room ends or after a week.
        </p>
        <Link href="/lobby" className={buttonClasses({ className: "mt-6" })}>
          Back to your canvases
        </Link>
      </div>
    </main>
  );
}

/**
 * A room after joining: the waiting room, then the canvas(es) for the mode, then the gallery.
 * One RoomConnection (SSE) for the page; everything below reads its snapshot.
 */
export function RoomView({ initial, me }: { initial: RoomDTO; me: Me }) {
  const [conn] = useState(() => new RoomConnection(initial));
  useEffect(() => {
    conn.open();
    return () => conn.close();
  }, [conn]);
  const snap = useRoom(conn);
  const { room } = snap;

  // Stable lookup for name tags (the studio keeps the first function it gets).
  const people = useRef(new Map<string, { name: string; color: string }>());
  useEffect(() => {
    people.current = new Map(room.participants.map((p) => [p.userId, p]));
  }, [room.participants]);
  const person = useCallback((id: string) => people.current.get(id) ?? null, []);

  if (snap.status === "removed") {
    return (
      <main className="flex min-h-dvh items-center justify-center bg-daylight p-4">
        <div className="max-w-md rounded-[32px] bg-paper p-8 text-center">
          <h1 className="text-2xl font-extrabold">You&apos;re no longer in this room</h1>
          <Link href="/lobby" className={buttonClasses({ className: "mt-6" })}>
            Back to your canvases
          </Link>
        </div>
      </main>
    );
  }
  if (room.status === "lobby") return <WaitingRoom conn={conn} snap={snap} me={me} />;
  if (room.status === "ended" && room.mode !== "shared") {
    return <RoomGallery conn={conn} room={room} me={me} person={person} />;
  }
  if (room.mode === "relay") return <RelayRoom conn={conn} snap={snap} me={me} person={person} />;
  const mine =
    room.mode === "shared"
      ? room.participants[0]?.canvasId
      : room.participants.find((p) => p.userId === me.id)?.canvasId;
  if (!mine) return <RoomNotFound />;
  const peek = room.mode === "side-by-side" && room.participants.length > 1;
  return (
    <RoomCanvas
      key={mine}
      canvasId={mine}
      conn={conn}
      me={me}
      person={person}
      lock={null}
      bar={<RoomBar conn={conn} snap={snap} me={me} />}
      reserveRight={peek ? PEEK_RESERVE : 0}
    >
      {peek && <CanvasPeek conn={conn} room={room} me={me} person={person} />}
    </RoomCanvas>
  );
}

/* ------------------------------------------------------------- canvases */

function useProject(canvasId: string) {
  return useQuery({
    queryKey: ["room-canvas", canvasId],
    queryFn: () => roomsApi.project(canvasId),
    staleTime: 60_000,
  });
}

function RoomCanvas({
  canvasId,
  conn,
  me,
  person,
  lock,
  bar,
  reserveRight,
  children,
}: {
  reserveRight?: number;
  canvasId: string;
  conn: RoomConnection;
  me: Me;
  person: (id: string) => { name: string; color: string } | null;
  lock: string | null;
  bar: React.ReactNode;
  children?: React.ReactNode;
}) {
  const project = useProject(canvasId);
  if (!project.data) {
    return (
      <div className="fixed inset-0 flex items-center justify-center bg-[#e9e9f1]">
        {project.error ? (
          <p role="alert" className="rounded-full bg-paper px-5 py-3 text-sm font-semibold">
            Couldn&apos;t open this canvas. Reload to try again.
          </p>
        ) : (
          <p className="flex items-center gap-3 rounded-full bg-paper px-5 py-3 text-sm font-semibold">
            <Loader2 size={18} className="animate-spin" aria-hidden /> Opening the canvas…
          </p>
        )}
      </div>
    );
  }
  return (
    <WorkspaceShell
      project={project.data}
      userId={me.id}
      room={{ roomId: conn.id, connection: conn, person, lock, bar, children, reserveRight }}
    />
  );
}

/* ---------------------------------------------------------------- relay */

const SWAP_MS = 2_400;

function RelayRoom({
  conn,
  snap,
  me,
  person,
}: {
  conn: RoomConnection;
  snap: RoomSnapshot;
  me: Me;
  person: (id: string) => { name: string; color: string } | null;
}) {
  const { room } = snap;
  const target = assignedCanvas(scheduleOf(room), me.id);
  // The canvas shown lags the schedule by a moment at each swap: the old one is locked
  // (your stroke is finished and sent) while "Time's up" shows, then the next one opens.
  const [shown, setShown] = useState<{ canvasId: string | null; round: number }>({
    canvasId: target,
    round: room.round,
  });
  const [swap, setSwap] = useState<{ to: string; round: number } | null>(null);
  useEffect(() => {
    if (room.status === "paused" || target === null || shown.canvasId === target) return;
    const t1 = setTimeout(() => setSwap({ to: target, round: room.round }), 0);
    const t2 = setTimeout(() => {
      setShown({ canvasId: target, round: room.round });
      setSwap(null);
    }, SWAP_MS);
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
    };
  }, [target, room.round, room.status, shown.canvasId]);

  const canvasId = shown.canvasId ?? room.participants.find((p) => p.userId === me.id)?.canvasId;
  if (!canvasId) return <RoomNotFound />;
  const owner = room.participants.find((p) => p.canvasId === canvasId);
  const lock =
    room.status === "paused"
      ? "The host paused the game"
      : canvasId !== target
        ? "Time's up! Passing the canvas on…"
        : null;
  return (
    <RoomCanvas
      key={canvasId}
      canvasId={canvasId}
      conn={conn}
      me={me}
      person={person}
      lock={lock}
      bar={<RoomBar conn={conn} snap={snap} me={me} drawingOn={owner} />}
    >
      {swap && (
        <SwapOverlay
          room={room}
          me={me}
          next={room.participants.find((p) => p.canvasId === swap.to)}
          round={swap.round}
        />
      )}
    </RoomCanvas>
  );
}

function SwapOverlay({
  room,
  me,
  next,
  round,
}: {
  room: RoomDTO;
  me: Me;
  next: RoomParticipantDTO | undefined;
  round: number;
}) {
  const [count, setCount] = useState(3);
  useEffect(() => {
    const t = setInterval(() => setCount((c) => Math.max(1, c - 1)), SWAP_MS / 3);
    return () => clearInterval(t);
  }, []);
  const whose = next?.userId === me.id ? "your own canvas" : `${next?.name ?? "the next"}'s canvas`;
  return (
    <div
      role="status"
      aria-live="assertive"
      data-testid="swap-overlay"
      className="absolute inset-0 z-30 flex items-center justify-center bg-midnight/40 p-4 backdrop-blur-[2px]"
    >
      <div className="w-full max-w-sm rounded-[32px] bg-paper p-8 text-center">
        <p className="text-[13px] font-semibold text-dim">
          Round {round + 1} of {room.totalRounds}
        </p>
        <h2 className="mt-1 text-3xl font-extrabold tracking-tight">Time&apos;s up!</h2>
        <p className="mt-2 text-[15px]">
          Next: <strong>{whose}</strong>
        </p>
        <div
          className="mx-auto mt-5 flex size-20 items-center justify-center rounded-full text-4xl font-extrabold text-midnight tabular-nums"
          style={{ background: next?.color ?? "#ffd23f" }}
          aria-hidden
        >
          {count}
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------- room bar */

function fmtClock(ms: number) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function RoomBar({
  conn,
  snap,
  me,
  drawingOn,
}: {
  conn: RoomConnection;
  snap: RoomSnapshot;
  me: Me;
  drawingOn?: RoomParticipantDTO;
}) {
  const { room, online, status } = snap;
  const toast = useToast();
  const isHost = room.hostId === me.id;
  const [copied, setCopied] = useState(false);
  const copyLink = async () => {
    const url = `${window.location.origin}/room/${room.code}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error(`Room code: ${formatRoomCode(room.code)}`);
    }
  };
  const act = async (action: string) => {
    try {
      await conn.act({ action });
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "That didn't work. Try again.");
    }
  };
  const shown = room.participants.slice(0, 4);
  const more = room.participants.length - shown.length;
  return (
    <div
      className="pointer-events-auto flex max-w-full min-w-0 items-center gap-1.5 rounded-full bg-paper p-1.5 shadow-[0_1px_0_rgba(16,16,20,0.04)]"
      data-testid="room-bar"
    >
      <span
        className={cn("hidden size-8 shrink-0 rounded-full p-1 sm:block", MODE_COPY[room.mode].bg)}
      >
        <ModeArt mode={room.mode} />
      </span>
      <button
        type="button"
        onClick={copyLink}
        className="flex h-8 shrink-0 items-center gap-1.5 rounded-full bg-daylight px-3 font-mono text-[13px] font-bold tracking-wider hover:bg-elev"
        aria-label={`Room code ${formatRoomCode(room.code)}. Copy invite link`}
        data-testid="room-code"
      >
        {formatRoomCode(room.code)}
        {copied ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden />}
      </button>

      {room.mode === "relay" && (
        <RelayClock conn={conn} room={room} me={me} drawingOn={drawingOn} />
      )}
      {room.status === "ended" && (
        <span className="shrink-0 rounded-full bg-elev px-3 py-1.5 text-[12px] font-semibold">
          Room ended
        </span>
      )}

      <ul className="flex shrink-0 items-center -space-x-1.5 pl-1" aria-label="People in the room">
        {shown.map((p) => (
          <li
            key={p.userId}
            className="relative"
            title={`${p.name}${online.has(p.userId) ? "" : " (away)"}`}
          >
            <span
              className={cn(
                "flex size-8 items-center justify-center rounded-full border-2 border-paper text-[12px] font-bold text-midnight",
                !online.has(p.userId) && "opacity-45",
              )}
              style={{ background: p.color }}
            >
              {p.image ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={p.image}
                  alt=""
                  referrerPolicy="no-referrer"
                  className="size-full rounded-full object-cover"
                />
              ) : (
                p.name.slice(0, 1).toUpperCase()
              )}
            </span>
            <span className="sr-only">
              {p.name}
              {p.userId === me.id ? " (you)" : ""}
              {online.has(p.userId) ? ", here" : ", away"}
            </span>
          </li>
        ))}
        {more > 0 && (
          <li className="flex size-8 items-center justify-center rounded-full border-2 border-paper bg-elev text-[11px] font-bold">
            +{more}
          </li>
        )}
      </ul>

      {(status === "reconnecting" || status === "polling") && (
        <span
          className="flex size-8 shrink-0 items-center justify-center rounded-full bg-tangerine/20 text-tangerine"
          title={
            status === "polling"
              ? "Live updates unavailable: refreshing every few seconds"
              : "Reconnecting…"
          }
          aria-label={status === "polling" ? "Refreshing every few seconds" : "Reconnecting"}
          role="status"
        >
          <WifiOff size={15} aria-hidden />
        </span>
      )}

      {isHost && room.status !== "ended" && (
        <DropdownMenu.Root>
          <DropdownMenu.Trigger
            aria-label="Room controls"
            className="flex size-8 shrink-0 items-center justify-center rounded-full hover:bg-daylight"
          >
            <MoreHorizontal size={18} />
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content align="end" sideOffset={8} className={menuContent}>
              {room.mode === "relay" && room.status === "live" && (
                <DropdownMenu.Item className={menuItem} onSelect={() => void act("pause")}>
                  <Pause size={16} aria-hidden /> Pause the game
                </DropdownMenu.Item>
              )}
              {room.mode === "relay" && room.status === "paused" && (
                <DropdownMenu.Item className={menuItem} onSelect={() => void act("resume")}>
                  <Play size={16} aria-hidden /> Resume
                </DropdownMenu.Item>
              )}
              {room.mode === "relay" && (
                <DropdownMenu.Item className={menuItem} onSelect={() => void act("next")}>
                  <SkipForward size={16} aria-hidden />
                  {room.round + 1 >= room.totalRounds ? "Finish the last round" : "Next round now"}
                </DropdownMenu.Item>
              )}
              <DropdownMenu.Item
                className={cn(menuItem, "text-danger")}
                onSelect={() => void act("end")}
              >
                <Square size={16} aria-hidden /> End for everyone
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      )}
    </div>
  );
}

function RelayClock({
  conn,
  room,
  me,
  drawingOn,
}: {
  conn: RoomConnection;
  room: RoomDTO;
  me: Me;
  drawingOn?: RoomParticipantDTO;
}) {
  const now = useNow(conn);
  const paused = room.status === "paused";
  const left = paused
    ? (room.pausedRemainingMs ?? 0)
    : room.roundEndsAt
      ? Date.parse(room.roundEndsAt) - now
      : 0;
  // At 0:00 ask the server to move the clock on (it advances once, whoever asks first).
  const asked = useRef(-1);
  useEffect(() => {
    if (paused || left > 0 || asked.current === room.round) return;
    asked.current = room.round;
    const t = setTimeout(
      () => void conn.act({ action: "tick" }).catch(() => {}),
      Math.random() * 600,
    );
    return () => clearTimeout(t);
  }, [paused, left, room.round, conn]);
  const warn = !paused && left <= 30_000;
  const whose = drawingOn?.userId === me.id ? "your canvas" : `${drawingOn?.name ?? "…"}'s`;
  return (
    <span
      className={cn(
        "flex h-8 min-w-0 items-center gap-1.5 rounded-full px-3 text-[13px] font-bold tabular-nums",
        paused ? "bg-elev" : warn ? "animate-pulse bg-tangerine text-midnight" : "bg-sunshine",
      )}
      data-testid="relay-clock"
      role="timer"
      aria-label={`Round ${room.round + 1} of ${room.totalRounds}, ${fmtClock(left)} left`}
    >
      {paused ? <Pause size={13} aria-hidden /> : <Timer size={13} aria-hidden />}
      <span>{fmtClock(left)}</span>
      <span className="font-semibold opacity-75 max-sm:hidden">
        · {room.round + 1}/{room.totalRounds}
      </span>
      {drawingOn && (
        <span className="hidden min-w-0 truncate font-semibold md:inline">· on {whose}</span>
      )}
    </span>
  );
}

/* --------------------------------------------------------- side by side */

/** The viewer's width plus a gap: "fit" keeps your own canvas clear of it. */
const PEEK_RESERVE = 352;

/** Another participant's canvas, live and view-only, floating over yours. */
function CanvasPeek({
  conn,
  room,
  me,
  person,
}: {
  conn: RoomConnection;
  room: RoomDTO;
  me: Me;
  person: (id: string) => { name: string; color: string } | null;
}) {
  const others = room.participants.filter((p) => p.userId !== me.id && p.canvasId);
  const [pick, setPick] = useState<string | null>(null);
  const [big, setBig] = useState(false);
  const current = others.find((p) => p.userId === pick) ?? others[0];
  if (!current?.canvasId) return null;
  return (
    <section
      aria-label={`${current.name}'s canvas`}
      data-testid="canvas-peek"
      className={cn(
        "absolute z-[15] flex flex-col overflow-hidden rounded-[24px] bg-paper p-1.5",
        big
          ? "inset-x-2 top-[118px] bottom-[132px] min-[1600px]:right-[372px] md:inset-x-auto md:top-[128px] md:right-3 md:bottom-20 md:w-[min(50vw,820px)] lg:right-[332px]"
          : "top-[118px] right-2 h-[150px] w-[46vw] max-w-[260px] min-[1600px]:right-[372px] md:top-[128px] md:right-3 md:h-[230px] md:w-[340px] md:max-w-none lg:right-[332px]",
      )}
    >
      <div className="flex min-w-0 items-center gap-1 pb-1.5">
        <div
          className="flex min-w-0 flex-1 gap-1 overflow-x-auto"
          role="tablist"
          aria-label="Whose canvas"
        >
          {others.map((p) => (
            <button
              key={p.userId}
              type="button"
              role="tab"
              aria-selected={p.userId === current.userId}
              onClick={() => setPick(p.userId)}
              className={cn(
                "flex h-7 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-[12px] font-bold",
                p.userId === current.userId ? "bg-midnight text-paper" : "bg-daylight",
              )}
            >
              <span className="size-2.5 rounded-full" style={{ background: p.color }} aria-hidden />
              <span className="max-w-[90px] truncate">{p.name}</span>
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={() => setBig((b) => !b)}
          aria-label={big ? "Make smaller" : "Make bigger"}
          className="flex size-7 shrink-0 items-center justify-center rounded-full hover:bg-daylight"
        >
          {big ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
        </button>
      </div>
      <div className="relative min-h-0 flex-1 overflow-hidden rounded-[18px] bg-[#e9e9f1]">
        <MiniCanvas
          key={current.canvasId}
          canvasId={current.canvasId}
          conn={conn}
          me={me}
          person={person}
        />
        <span className="pointer-events-none absolute bottom-1.5 left-1.5 flex items-center gap-1 rounded-full bg-paper/90 px-2 py-0.5 text-[11px] font-semibold">
          <Eye size={11} aria-hidden /> Watching live
        </span>
      </div>
    </section>
  );
}

/** A small, view-only live canvas (pan and pinch to look around). */
function MiniCanvas({
  canvasId,
  conn,
  me,
  person,
}: {
  canvasId: string;
  conn: RoomConnection;
  me: Me;
  person: (id: string) => { name: string; color: string } | null;
}) {
  const project = useProject(canvasId);
  if (!project.data) {
    return (
      <div className="flex size-full items-center justify-center">
        <Loader2 size={18} className="animate-spin text-dim" aria-label="Loading" />
      </div>
    );
  }
  return <MiniCanvasInner project={project.data} conn={conn} me={me} person={person} />;
}

function MiniCanvasInner({
  project,
  conn,
  me,
  person,
}: {
  project: ProjectDTO;
  conn: RoomConnection;
  me: Me;
  person: (id: string) => { name: string; color: string } | null;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const liveRef = useRef<HTMLCanvasElement>(null);
  const [studio] = useState(
    () =>
      new Studio({
        project: { ...project, role: "viewer" },
        userId: me.id,
        room: { roomId: conn.id, connection: conn, person },
        keyboard: false,
      }),
  );
  const state = useSyncExternalStore(studio.subscribe, studio.getState, studio.getState);
  useEffect(() => {
    studio.setLiveOverlay(liveRef.current);
    void studio.start(canvasRef.current!);
    return () => void studio.dispose();
  }, [studio]);
  return (
    <>
      <canvas
        ref={canvasRef}
        className="absolute inset-0 size-full cursor-grab touch-none active:cursor-grabbing"
        role="img"
        aria-label={`${project.name}, drawn live`}
        data-testid="peek-artboard"
        data-status={state.status}
      />
      <canvas
        ref={liveRef}
        aria-hidden
        className="pointer-events-none absolute inset-0 size-full"
      />
    </>
  );
}

/* --------------------------------------------------------------- gallery */

function RoomGallery({
  conn,
  room,
  me,
  person,
}: {
  conn: RoomConnection;
  room: RoomDTO;
  me: Me;
  person: (id: string) => { name: string; color: string } | null;
}) {
  const canvases = room.participants.filter((p) => p.canvasId);
  return (
    <main className="min-h-dvh bg-daylight px-3 py-6 sm:px-6" data-testid="room-gallery">
      <div className="mx-auto max-w-5xl">
        <Link
          href="/lobby"
          className="inline-flex items-center gap-1.5 rounded-full bg-paper px-4 py-2 text-[14px] font-semibold"
        >
          <ArrowLeft size={16} aria-hidden /> Your canvases
        </Link>
        <div className={cn("mt-4 rounded-[32px] px-6 py-8 sm:px-10", MODE_COPY[room.mode].bg)}>
          <p className="text-[13px] font-semibold">{room.name}</p>
          <h1 className="mt-1 text-[clamp(2rem,5vw,3.5rem)] leading-none font-extrabold tracking-tight">
            {room.mode === "relay" ? "That's a wrap!" : "Room ended"}
          </h1>
          <p className="mt-3 max-w-xl text-[15px] font-medium">
            {room.mode === "relay"
              ? "Every canvas went around the room. Each one stays with the person who started it; everyone else can still look."
              : "Your canvases are saved in your lobby."}
          </p>
        </div>
        <ul className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {canvases.map((p) => (
            <GalleryCard
              key={p.canvasId}
              participant={p}
              me={me}
              room={room}
              conn={conn}
              person={person}
            />
          ))}
        </ul>
      </div>
    </main>
  );
}

function GalleryCard({
  participant,
  me,
  room,
  conn,
  person,
}: {
  participant: RoomParticipantDTO;
  me: Me;
  room: RoomDTO;
  conn: RoomConnection;
  person: (id: string) => { name: string; color: string } | null;
}) {
  const mine = participant.userId === me.id;
  const artists =
    room.mode === "relay"
      ? Array.from({ length: room.totalRounds }, (_, r) => {
          const n = room.participants.length;
          const j = room.participants.findIndex((p) => p.canvasId === participant.canvasId);
          for (let i = 0; i < n; i++)
            if (canvasIndexFor(i, r, n) === j) return room.participants[i];
          return null;
        }).filter(
          (p, i, a): p is RoomParticipantDTO =>
            !!p && a.findIndex((q) => q?.userId === p.userId) === i,
        )
      : [participant];
  return (
    <li className="overflow-hidden rounded-[28px] bg-paper" data-testid="gallery-card">
      {/* The real artwork, rendered live (thumbnails can lag the last stroke). */}
      <div className="relative aspect-[4/3] bg-[#e9e9f1]">
        <MiniCanvas canvasId={participant.canvasId!} conn={conn} me={me} person={person} />
      </div>
      <div className="flex items-center gap-3 p-4">
        <div className="min-w-0 flex-1">
          <p className="truncate text-[15px] font-bold">
            {mine ? "Your canvas" : `${participant.name}'s canvas`}
          </p>
          <p className="truncate text-[12px] text-dim">
            {room.mode === "relay"
              ? `Drawn by ${artists.map((a) => a.name).join(", ")}`
              : "Side by side"}
          </p>
        </div>
        <Link
          href={`/canvas/${participant.canvasId}`}
          className={buttonClasses({ size: "sm", variant: mine ? "primary" : "secondary" })}
        >
          {mine ? "Keep drawing" : "View"}
        </Link>
      </div>
    </li>
  );
}
