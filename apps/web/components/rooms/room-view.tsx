"use client";

import { PlayAgain } from "@/components/games/game-room";
import Link from "@/components/i18n/link";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import { DropdownMenu } from "radix-ui";
import {
  ArrowLeft,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Eye,
  EyeOff,
  Maximize2,
  MoreHorizontal,
  Pause,
  Play,
  SkipForward,
  Square,
  Timer,
  WifiOff,
  X,
} from "lucide-react";
import { buttonClasses } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { WorkspaceShell } from "@/components/workspace/workspace-shell";
import { ApiError } from "@/lib/api/errors";
import { useLiveSlot } from "@/lib/drawing/gl-budget";
import { Studio } from "@/lib/drawing/studio";
import type { ProjectDTO } from "@/lib/projects/schemas";
import { formatRoomCode } from "@/lib/rooms/codes";
import { roomsApi } from "@/lib/rooms/client";
import { RoomConnection, type RoomSnapshot } from "@/lib/rooms/connection";
import { acquireRealtime } from "@/lib/realtime/socket";
import { assignedCanvas, canvasIndexFor } from "@/lib/rooms/schedule";
import type { RoomDTO, RoomParticipantDTO } from "@/lib/rooms/schemas";
import { cn } from "@/lib/utils";
import { LostArt } from "@/components/lost-art";
import { MODE_TINT } from "./mode-art";
import { WaitingRoom } from "./waiting-room";
import { GameRoom } from "@/components/games/game-room";
import { isGameMode } from "@/lib/rooms/constants";
import { iconButtonClasses } from "@/components/ui/icon-button";
import { menuClasses } from "@/components/ui/menu";
import { MessageCard, MessageScreen } from "@/components/ui/message-card";
import { Spinner } from "@/components/ui/spinner";
import { headingClasses } from "@/components/ui/typography";
import { cardClasses } from "@/components/ui/card";
import { RoomLockButton } from "./passcode";
import { TimelapseButton, TimelapsePlayer, timelapseArtists } from "./timelapse";

export type Me = { id: string; name: string; image: string | null };

/** The relay schedule as the client sees it (server ids are strings already). */
function scheduleOf(room: RoomDTO) {
  return {
    mode: room.mode,
    status: room.status,
    participants: room.participants.map((p) => ({ userId: p.userId, canvasId: p.canvasId })),
    round: room.round,
    totalRounds: room.totalRounds,
    roundMs: room.settings.roundSeconds * 1000,
    roundEndsAt: room.roundEndsAt ? Date.parse(room.roundEndsAt) : null,
  };
}

export function useRoom(conn: RoomConnection): RoomSnapshot {
  return useSyncExternalStore(conn.subscribe, conn.getSnapshot, conn.getSnapshot);
}

/** Ticks every `ms` while mounted (countdowns). */
export function useNow(conn: RoomConnection, ms = 250) {
  const [now, setNow] = useState(() => conn.now());
  useEffect(() => {
    const t = setInterval(() => setNow(conn.now()), ms);
    return () => clearInterval(t);
  }, [conn, ms]);
  return now;
}

export function RoomNotFound() {
  return (
    <MessageScreen>
      <MessageCard
        art={<LostArt className="w-44" />}
        title="No room with that code"
        actions={
          <Link href="/canvas" className={buttonClasses()}>
            Back to your canvases
          </Link>
        }
      >
        Check the code with your friend. Codes stop working when the room ends or after a week.
      </MessageCard>
    </MessageScreen>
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

  // Wake the realtime service from the waiting room on, so its machine is up before the
  // first stroke (it stops itself when no socket is open). The canvases share this socket;
  // it closes itself after a few idle minutes. Not for a finished room.
  const ended = room.status === "ended";
  const realtime = useRef<ReturnType<typeof acquireRealtime> | null>(null);
  useEffect(() => {
    if (ended) return;
    const rt = acquireRealtime(initial.id);
    realtime.current = rt;
    return () => {
      realtime.current = null;
      rt.release();
    };
  }, [ended, initial.id]);
  // A waiting room where something happens (people join, the host changes a setting, the
  // game starts) is about to draw: keep the socket, or open it again, so the machine is up.
  // A waiting room where nothing happens lets it go after a few minutes.
  useEffect(() => {
    if (room.status === "lobby" || room.status === "live") realtime.current?.socket.start();
  }, [room.rev, room.status]);

  // Stable lookup for name tags (the studio keeps the first function it gets).
  const people = useRef(new Map<string, { name: string; color: string }>());
  useEffect(() => {
    people.current = new Map(room.participants.map((p) => [p.userId, p]));
  }, [room.participants]);
  const person = useCallback((id: string) => people.current.get(id) ?? null, []);

  if (snap.status === "removed") {
    return (
      <MessageScreen>
        <MessageCard
          title="You're no longer in this room"
          actions={
            <Link href="/canvas" className={buttonClasses()}>
              Back to your canvases
            </Link>
          }
        />
      </MessageScreen>
    );
  }
  if (room.status === "lobby") return <WaitingRoom conn={conn} snap={snap} me={me} />;
  if (isGameMode(room.mode)) return <GameRoom conn={conn} snap={snap} me={me} person={person} />;
  if (room.status === "ended" && room.mode !== "shared") {
    return <RoomGallery conn={conn} room={room} me={me} person={person} />;
  }
  if (room.mode === "relay") return <RelayRoom conn={conn} snap={snap} me={me} person={person} />;
  const mine =
    room.mode === "shared"
      ? room.participants[0]?.canvasId
      : room.participants.find((p) => p.userId === me.id)?.canvasId;
  if (!mine) return <RoomNotFound />;
  if (room.mode === "side-by-side")
    return <SideBySide conn={conn} snap={snap} me={me} person={person} mine={mine} />;
  return (
    <RoomCanvas
      key={mine}
      canvasId={mine}
      conn={conn}
      me={me}
      person={person}
      lock={null}
      bar={<RoomBar conn={conn} snap={snap} me={me} />}
    />
  );
}

/**
 * Side by side: everyone's canvas sits on your drawing surface next to yours (at most 4 to a
 * row; pan or zoom out to look around). Pinned ones also show big at the side, where
 * "Watching live" follows that person's pen.
 */
function SideBySide({
  conn,
  snap,
  me,
  person,
  mine,
}: {
  conn: RoomConnection;
  snap: RoomSnapshot;
  me: Me;
  person: (id: string) => { name: string; color: string } | null;
  mine: string;
}) {
  const { room } = snap;
  const withCanvas = room.participants.filter((p) => p.canvasId);
  const others = withCanvas.filter((p) => p.userId !== me.id);
  // Re-lay out only when who is in the room changes.
  const layoutKey = withCanvas.map((p) => `${p.userId}:${p.canvasId}`).join(",");
  const people = useMemo(
    () => {
      const list = room.participants.filter((p) => p.canvasId);
      return [...list.filter((p) => p.userId === me.id), ...list.filter((p) => p.userId !== me.id)];
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [layoutKey, me.id],
  );

  // Who you're watching (at most two; the newest pushes out the oldest). Watching shows their
  // canvas at the side, following their pen.
  const [chosen, setChosen] = useState<string[]>([]);
  const pins = chosen.filter((id) => others.some((o) => o.userId === id));
  const pin = (id: string) =>
    setChosen((cur) => [...cur.filter((x) => x !== id), id].slice(-MAX_PINS));
  const unpin = (id: string) => setChosen((cur) => cur.filter((x) => x !== id));
  const bar = <RoomBar conn={conn} snap={snap} me={me} />;
  const { canvasWidth: width, canvasHeight: height } = room.settings;
  return (
    <RoomCanvas
      key={mine}
      canvasId={mine}
      conn={conn}
      me={me}
      person={person}
      lock={null}
      bar={bar}
      reserveRight={pins.length > 0 ? PEEK_RESERVE : 0}
    >
      {(studio: Studio) => (
        <>
          {others.length > 0 && (
            <SurfaceCanvases
              studio={studio}
              conn={conn}
              me={me}
              person={person}
              people={people}
              width={width}
              height={height}
              pins={pins}
              onWatch={(id) => (pins.includes(id) ? unpin(id) : pin(id))}
            />
          )}
          {pins.length > 0 && (
            <CanvasPeek
              conn={conn}
              me={me}
              person={person}
              pinned={pins.map((id) => others.find((o) => o.userId === id)!)}
              ratio={`${width} / ${height}`}
              onClose={unpin}
            />
          )}
        </>
      )}
    </RoomCanvas>
  );
}

/** Canvases a row holds on the shared surface (yours first, then everyone else's). */
const SURFACE_COLS = 4;
/** Space between canvases on the surface, as a share of the canvas width. */
const SURFACE_GAP = 0.12;
/** Long side (CSS px) of each neighbour's live preview before it is scaled onto the surface. */
const SURFACE_PREVIEW = 720;
/** The preview studio's fit padding (`Studio.fit`), outside the artwork. */
const PREVIEW_PAD = 24;

function surfaceSlot(i: number, w: number, h: number) {
  const gap = Math.round(w * SURFACE_GAP);
  return {
    x: (i % SURFACE_COLS) * (w + gap),
    y: Math.floor(i / SURFACE_COLS) * (h + gap),
  };
}

/**
 * Everyone's canvas, laid out on your drawing surface: yours first, then the others next to
 * it, at most 4 to a row. They pan and zoom with your view; your pen only draws on yours.
 */
export function SurfaceCanvases({
  studio,
  conn,
  roomId,
  fitAll = false,
  me,
  person,
  people,
  width,
  height,
  pins,
  onWatch,
}: {
  studio: Studio;
  /** Null after the room has expired (then `roomId`): the drawings as last saved. */
  conn: RoomConnection | null;
  roomId?: string;
  me: Me;
  person: (id: string) => { name: string; color: string } | null;
  /** Everyone with a canvas, you first. */
  people: RoomParticipantDTO[];
  width: number;
  height: number;
  /** Who you're watching (shown big at the side). */
  pins: string[];
  /** Without it there's no Watch button (nothing live to follow). */
  onWatch?: (userId: string) => void;
  /** Fit (on open and "Fit to screen") frames every canvas, not just yours. */
  fitAll?: boolean;
}) {
  const planeRef = useRef<HTMLDivElement>(null);
  const chipRefs = useRef(new Map<string, HTMLDivElement>());
  const place = useCallback(() => {
    const m = studio.viewMatrix();
    const plane = planeRef.current;
    if (!m || !plane) return;
    plane.style.transform = `matrix(${m.join(",")})`;
    plane.style.visibility = "visible";
    people.forEach((p, i) => {
      const chip = chipRefs.current.get(p.userId);
      if (!chip) return;
      const s = surfaceSlot(i, width, height);
      const x = m[0] * s.x + m[2] * s.y + m[4];
      const y = m[1] * s.x + m[3] * s.y + m[5];
      chip.style.transform = `translate(${Math.round(x)}px, ${Math.round(y - 52)}px)`;
      // Never wider than its canvas on screen; just the colour dot once that's too small.
      const tile = Math.hypot(m[0], m[1]) * width;
      chip.style.maxWidth = `${Math.max(32, Math.min(260, tile))}px`;
      chip.dataset.compact = String(tile < (p.userId === me.id ? 90 : 130));
    });
  }, [studio, people, width, height, me.id]);

  useEffect(() => {
    place();
    const off = studio.subscribeView(place);
    return () => {
      off();
    };
  }, [studio, place]);

  const count = people.length;
  useEffect(() => {
    if (!fitAll) return;
    const cols = Math.min(count, SURFACE_COLS);
    const rows = Math.ceil(count / SURFACE_COLS);
    const gap = Math.round(width * SURFACE_GAP);
    studio.setFitArea({ w: cols * width + (cols - 1) * gap, h: rows * height + (rows - 1) * gap });
    return () => studio.setFitArea(null);
  }, [fitAll, studio, count, width, height]);

  const k = SURFACE_PREVIEW / Math.max(width, height);
  const inner = { w: width * k + 2 * PREVIEW_PAD, h: height * k + 2 * PREVIEW_PAD };
  return (
    <>
      <div
        className="pointer-events-none absolute inset-0 z-[2] overflow-hidden"
        aria-label="Everyone's canvases"
        role="group"
        data-testid="surface"
      >
        <div
          ref={planeRef}
          className="absolute top-0 left-0 origin-top-left"
          style={{ visibility: "hidden" }}
        >
          {people.map((p, i) => {
            if (p.userId === me.id) return null;
            const s = surfaceSlot(i, width, height);
            return (
              <div
                key={p.userId}
                className="absolute overflow-hidden bg-paper"
                style={{ left: s.x, top: s.y, width, height }}
              >
                <div
                  className="absolute origin-top-left"
                  style={{
                    left: -PREVIEW_PAD / k,
                    top: -PREVIEW_PAD / k,
                    width: inner.w,
                    height: inner.h,
                    transform: `scale(${1 / k})`,
                  }}
                >
                  <WhenVisible>
                    {/* Shown small and scaled: 1× is all the screen can show (GPU memory). */}
                    <MiniCanvas
                      canvasId={p.canvasId!}
                      conn={conn}
                      roomId={roomId}
                      me={me}
                      person={person}
                      maxDpr={1}
                      budgeted
                    />
                  </WhenVisible>
                </div>
              </div>
            );
          })}
        </div>
        {people.map((p) => {
          const you = p.userId === me.id;
          const pinned = pins.includes(p.userId);
          return (
            <div
              key={p.userId}
              ref={(el) => {
                if (el) chipRefs.current.set(p.userId, el);
                else chipRefs.current.delete(p.userId);
              }}
              data-testid={you ? "surface-you" : "surface-tile"}
              aria-label={you ? "Your canvas" : `${p.name}'s canvas`}
              title={you ? "Your canvas" : p.name}
              className="group absolute top-0 left-0 flex h-11 max-w-[260px] items-center gap-1 rounded-full bg-paper py-0 pr-0 pl-3.5 text-[13px] font-bold shadow-[0_2px_8px_rgba(16,16,20,0.1)] data-[compact=true]:size-8 data-[compact=true]:justify-center data-[compact=true]:p-0"
              style={{ pointerEvents: you ? "none" : "auto" }}
            >
              <span
                className="size-2.5 shrink-0 rounded-full"
                style={{ background: p.color }}
                aria-hidden
              />
              <span className="min-w-0 truncate pr-1 group-data-[compact=true]:hidden">
                {you ? `${p.name} · You` : p.name}
              </span>
              {!you && onWatch && (
                <span className="flex shrink-0 items-center gap-1 group-data-[compact=true]:hidden">
                  <button
                    type="button"
                    onClick={() => onWatch(p.userId)}
                    aria-pressed={pinned}
                    aria-label={pinned ? `Stop watching ${p.name}` : `Watch ${p.name} live`}
                    title={pinned ? "Stop watching" : "Watch live beside your canvas"}
                    className={cn(
                      iconButtonClasses(),
                      pinned ? "bg-midnight text-paper" : "hover:bg-daylight",
                    )}
                  >
                    {pinned ? <EyeOff size={17} /> : <Eye size={17} />}
                  </button>
                </span>
              )}
            </div>
          );
        })}
      </div>
    </>
  );
}

/**
 * Mounts a live canvas only while it is on screen (or nearly). Each one holds a WebGL context and
 * browsers keep about 16 per page, dropping the oldest (your own canvas!) past that; a room of 16
 * would otherwise reach the limit.
 */
function WhenVisible({ children }: { children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(
      (entries) => {
        const last = entries[entries.length - 1];
        if (last) setSeen(last.isIntersecting);
      },
      { rootMargin: "120px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return (
    <div ref={ref} className="absolute inset-0">
      {seen && children}
    </div>
  );
}

/* ------------------------------------------------------------- canvases */

export function useProject(canvasId: string) {
  return useQuery({
    queryKey: ["room-canvas", canvasId],
    queryFn: () => roomsApi.project(canvasId),
    staleTime: 60_000,
  });
}

export function RoomCanvas({
  canvasId,
  conn,
  me,
  person,
  lock,
  bar,
  reserveRight,
  children,
  arrive = false,
}: {
  /** Ease the workspace in (a relay canvas arriving after a swap). */
  arrive?: boolean;
  reserveRight?: number;
  canvasId: string;
  conn: RoomConnection;
  me: Me;
  person: (id: string) => { name: string; color: string } | null;
  lock: string | null;
  bar: React.ReactNode;
  children?: React.ReactNode | ((studio: Studio) => React.ReactNode);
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
            <Spinner size={18} /> Opening the canvas…
          </p>
        )}
      </div>
    );
  }
  const shell = (
    <WorkspaceShell
      project={project.data}
      userId={me.id}
      room={{ roomId: conn.id, connection: conn, person, lock, bar, children, reserveRight }}
    />
  );
  if (!arrive) return shell;
  return (
    <div
      className="fixed inset-0"
      style={{ animation: "canvas-arrive 420ms cubic-bezier(.2,.9,.3,1) both" }}
    >
      {shell}
    </div>
  );
}

/* ---------------------------------------------------------------- relay */

const SWAP_MS = 3_200;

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
      arrive={shown.round > 0}
      bar={<RoomBar conn={conn} snap={snap} me={me} />}
    >
      {swap && (
        <SwapOverlay
          room={room}
          me={me}
          conn={conn}
          person={person}
          from={owner}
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
  conn,
  person,
  from,
  next,
  round,
}: {
  room: RoomDTO;
  me: Me;
  conn: RoomConnection;
  person: (id: string) => { name: string; color: string } | null;
  /** The canvas you were drawing on. */
  from: RoomParticipantDTO | undefined;
  /** Whose canvas you get next. */
  next: RoomParticipantDTO | undefined;
  round: number;
}) {
  // Captions follow the animation: pens down → swapping → your turn.
  const [phase, setPhase] = useState(0);
  useEffect(() => {
    const a = setTimeout(() => setPhase(1), SWAP_MS * 0.22);
    const b = setTimeout(() => setPhase(2), SWAP_MS * 0.5);
    return () => {
      clearTimeout(a);
      clearTimeout(b);
    };
  }, []);
  const whose = (p: RoomParticipantDTO | undefined) =>
    p?.userId === me.id ? "your own canvas" : `${p?.name ?? "the next"}'s canvas`;
  const ratio = `${room.settings.canvasWidth} / ${room.settings.canvasHeight}`;
  const caption = [
    { title: "Time's up! Pens down.", sub: `Turn ${round} of ${room.totalRounds} is done` },
    { title: "Swapping canvases…", sub: `Passing ${whose(from)} on` },
    { title: "Your turn!", sub: `Now you're adding to ${whose(next)}` },
  ][phase];
  const card = (p: RoomParticipantDTO | undefined, anim: string, testId: string) => (
    <div
      data-testid={testId}
      className="absolute inset-0 m-auto flex h-fit w-full flex-col rounded-card bg-paper p-2 shadow-[0_24px_60px_-20px_rgba(16,16,20,0.55)]"
      style={{ animation: `${anim} ${SWAP_MS}ms cubic-bezier(.3,.8,.25,1) both` }}
    >
      <div className="flex items-center gap-1.5 px-2 pt-0.5 pb-2 text-[13px] font-bold">
        <span className="size-2.5 rounded-full" style={{ background: p?.color }} aria-hidden />
        <span className="truncate">
          {p?.userId === me.id ? "Your canvas" : `${p?.name}'s canvas`}
        </span>
      </div>
      <div
        className="relative overflow-hidden rounded-[20px] bg-[#e9e9f1]"
        style={{ aspectRatio: ratio }}
      >
        {p?.canvasId && <MiniCanvas canvasId={p.canvasId} conn={conn} me={me} person={person} />}
      </div>
    </div>
  );
  return (
    <div
      role="status"
      aria-live="assertive"
      data-testid="swap-overlay"
      className="absolute inset-0 z-30 flex flex-col items-center justify-center gap-6 overflow-hidden bg-midnight/55 p-4 backdrop-blur-[3px]"
      style={{ animation: `swap-backdrop ${SWAP_MS}ms ease both` }}
    >
      <div
        key={phase}
        className="text-center text-paper"
        style={{ animation: "swap-caption 320ms ease-out both" }}
      >
        <h2 className={headingClasses("page")}>{caption.title}</h2>
        <p className="mt-1 text-[15px] font-semibold text-paper/80">{caption.sub}</p>
      </div>
      <div className="relative h-[min(52vh,420px)] w-[min(78vw,340px)]">
        {card(from, "swap-out", "swap-from")}
        {card(next, "swap-in", "swap-to")}
      </div>
    </div>
  );
}

/* -------------------------------------------------------------- room bar */

export function fmtClock(ms: number) {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export function RoomBar({ conn, snap, me }: { conn: RoomConnection; snap: RoomSnapshot; me: Me }) {
  const { room, online, status } = snap;
  const toast = useToast();
  const isHost = room.hostId === me.id;
  const [copied, setCopied] = useState(false);
  // Copies just the code ("K7MQ-2XDP"): friends type it into "Have a code?".
  const copyCode = async () => {
    try {
      await navigator.clipboard.writeText(formatRoomCode(room.code));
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
    <>
      {/* Pop-ups for people asking; those who asked while the room had a passcode wait
          quietly in the lock's list instead. */}
      {isHost && room.status !== "ended" && room.requests.some((q) => !q.quiet) && (
        <JoinRequests conn={conn} room={room} />
      )}
      <div
        className="pointer-events-auto top-16 flex max-w-full min-w-0 items-center gap-1.5 rounded-full bg-paper p-1.5 shadow-[0_1px_0_rgba(16,16,20,0.04)]"
        data-testid="room-bar"
      >
        <button
          type="button"
          onClick={copyCode}
          className="flex h-11 shrink-0 items-center gap-1.5 rounded-full bg-daylight px-4 font-mono text-[13px] font-bold tracking-wider hover:bg-elev"
          aria-label={`Room code ${formatRoomCode(room.code)}. Copy code`}
          data-testid="room-code"
        >
          {formatRoomCode(room.code)}
          {copied ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden />}
        </button>

        {isHost &&
          room.status !== "ended" &&
          (room.mode === "shared" || room.mode === "side-by-side") && (
            <RoomLockButton conn={conn} room={room} />
          )}
        {room.mode === "relay" && <RelayClock conn={conn} room={room} />}
        {room.status === "ended" && (
          // "Ended" on narrow phones: with 16 people the bar is full and must fit 375 px.
          <span className="shrink-0 rounded-full bg-elev px-3 py-1.5 text-[12px] font-semibold">
            <span className="max-[420px]:sr-only">Room ended</span>
            <span className="min-[421px]:hidden" aria-hidden>
              Ended
            </span>
          </span>
        )}

        <ul
          className="flex shrink-0 items-center -space-x-1.5 pl-1"
          aria-label="People in the room"
        >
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
            className={iconButtonClasses({
              className: "bg-tangerine/20 text-tangerine hover:bg-tangerine/30",
            })}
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
            <DropdownMenu.Trigger aria-label="Room controls" className={iconButtonClasses()}>
              <MoreHorizontal size={18} />
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
              <DropdownMenu.Content align="end" sideOffset={8} className={menuClasses.content}>
                {room.mode === "relay" && room.status === "live" && (
                  <DropdownMenu.Item
                    className={menuClasses.item}
                    onSelect={() => void act("pause")}
                  >
                    <Pause size={16} aria-hidden /> Pause the game
                  </DropdownMenu.Item>
                )}
                {room.mode === "relay" && room.status === "paused" && (
                  <DropdownMenu.Item
                    className={menuClasses.item}
                    onSelect={() => void act("resume")}
                  >
                    <Play size={16} aria-hidden /> Resume
                  </DropdownMenu.Item>
                )}
                {isGameMode(room.mode) &&
                  room.status === "live" &&
                  room.game?.phase !== "reveal" && (
                    <DropdownMenu.Item
                      className={menuClasses.item}
                      onSelect={() => void act("next")}
                    >
                      <SkipForward size={16} aria-hidden /> Skip ahead now
                    </DropdownMenu.Item>
                  )}
                {room.mode === "relay" && (
                  <DropdownMenu.Item className={menuClasses.item} onSelect={() => void act("next")}>
                    <SkipForward size={16} aria-hidden />
                    {room.round + 1 >= room.totalRounds ? "Finish the last turn" : "Next turn now"}
                  </DropdownMenu.Item>
                )}
                <DropdownMenu.Item
                  className={cn(menuClasses.item, menuClasses.danger)}
                  onSelect={() => void act("end")}
                >
                  <Square size={16} aria-hidden /> End for everyone
                </DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Portal>
          </DropdownMenu.Root>
        )}
      </div>
    </>
  );
}

/**
 * The host's knock-knock cards: someone asked to join after the start. Admit lets them in
 * (side by side: with a canvas of their own); Decline turns them away (they may ask again).
 */
function JoinRequests({ conn, room }: { conn: RoomConnection; room: RoomDTO }) {
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const decide = async (userId: string, name: string, action: "admit" | "decline") => {
    setBusy(userId);
    try {
      await conn.act({ action, userId });
      if (action === "admit") toast.success(`${name} is in`);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "That didn't work. Try again.");
    } finally {
      setBusy(null);
    }
  };
  return (
    <section
      aria-label="Asking to join"
      data-testid="join-requests"
      className="pointer-events-auto fixed top-[124px] left-1/2 z-40 flex w-[min(92vw,380px)] -translate-x-1/2 flex-col gap-2"
    >
      {room.requests
        .filter((q) => !q.quiet)
        .map((q) => (
          <div
            key={q.userId}
            role="alert"
            className="pop-in flex items-center gap-3 rounded-panel bg-midnight p-2.5 pl-3 text-paper shadow-[0_12px_32px_-12px_rgba(16,16,20,0.5)]"
          >
            <span className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-full bg-sunshine text-[15px] font-bold text-midnight">
              {q.image ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={q.image}
                  alt=""
                  referrerPolicy="no-referrer"
                  className="size-full object-cover"
                />
              ) : (
                q.name.slice(0, 1).toUpperCase()
              )}
            </span>
            <p className="min-w-0 flex-1 text-[14px] leading-tight">
              <strong className="block truncate">{q.name}</strong>
              <span className="text-[12.5px] text-paper/70">wants to join</span>
            </p>
            <button
              type="button"
              disabled={busy === q.userId}
              onClick={() => void decide(q.userId, q.name, "decline")}
              className="h-11 shrink-0 rounded-full px-4 text-[13px] font-bold text-paper/80 hover:bg-paper/10 disabled:opacity-50"
            >
              Decline
            </button>
            <button
              type="button"
              disabled={busy === q.userId}
              onClick={() => void decide(q.userId, q.name, "admit")}
              className="flex h-11 shrink-0 items-center gap-1 rounded-full bg-sunshine px-4 text-[13px] font-bold text-midnight active:scale-95 disabled:opacity-50"
            >
              {busy === q.userId && <Spinner size={14} />}
              Admit
            </button>
          </div>
        ))}
    </section>
  );
}

/**
 * Where a relay is: turns count every swap; a round is one lap of turns (every canvas
 * round everyone once). "Turn 1/2", or "Round 1/2 · Turn 2/3" when there are several laps.
 */
export function relayPosition(room: Pick<RoomDTO, "round" | "totalRounds" | "participants">) {
  const n = Math.max(1, room.participants.length);
  const laps = Math.max(1, Math.round(room.totalRounds / n));
  const perLap = laps > 1 ? n : room.totalRounds;
  const lap = Math.floor(room.round / perLap) + 1;
  const turn = (room.round % perLap) + 1;
  const short =
    laps > 1 ? `Round ${lap}/${laps} · Turn ${turn}/${perLap}` : `Turn ${turn}/${perLap}`;
  const label =
    laps > 1 ? `Round ${lap} of ${laps}, turn ${turn} of ${perLap}` : `Turn ${turn} of ${perLap}`;
  return { short, label };
}

/** Just the countdown and the turn ("2:41 · Turn 1/2"); whose canvas it is shows in the title. */
function RelayClock({ conn, room }: { conn: RoomConnection; room: RoomDTO }) {
  const now = useNow(conn);
  const paused = room.status === "paused";
  const left = paused
    ? (room.pausedRemainingMs ?? 0)
    : room.roundEndsAt
      ? Date.parse(room.roundEndsAt) - now
      : 0;
  // At 0:00 ask the server to move the clock on (it advances once, whoever asks first).
  // Depends on "time's up", not on the time left (which changes 4× a second and would
  // cancel the request), and asks again every few seconds until the round moves.
  const due = !paused && left <= 0;
  useEffect(() => {
    if (!due) return;
    let t: ReturnType<typeof setTimeout>;
    const ask = () => {
      void conn.act({ action: "tick" }).catch(() => {});
      t = setTimeout(ask, 3_000);
    };
    t = setTimeout(ask, Math.random() * 600);
    return () => clearTimeout(t);
  }, [due, room.round, conn]);
  // Hurry up near the end: the last 30 s, or the last quarter of a short turn.
  const warn = !paused && left <= Math.min(30_000, room.settings.roundSeconds * 250);
  const pos = relayPosition(room);
  return (
    <span
      className={cn(
        "flex h-11 min-w-0 items-center gap-1.5 rounded-full px-4 text-[13px] font-bold tabular-nums",
        paused ? "bg-elev" : warn ? "animate-pulse bg-tangerine text-midnight" : "bg-sunshine",
      )}
      data-testid="relay-clock"
      role="timer"
      aria-label={`${pos.label}, ${fmtClock(left)} left`}
    >
      {paused ? <Pause size={13} aria-hidden /> : <Timer size={13} aria-hidden />}
      <span>{fmtClock(left)}</span>
      <span className="font-semibold whitespace-nowrap opacity-75">· {pos.short}</span>
    </span>
  );
}

/* --------------------------------------------------------- side by side */

/** The viewer's width plus a gap: "fit" keeps your own canvas clear of it. */
const PEEK_RESERVE = 352;

/** Another participant's canvas, live and view-only, floating over yours. */
function CanvasPeek({
  conn,
  me,
  person,
  pinned,
  ratio,
  onClose,
}: {
  conn: RoomConnection;
  me: Me;
  person: (id: string) => { name: string; color: string } | null;
  pinned: RoomParticipantDTO[];
  /** The room's canvas shape, "W / H". */
  ratio: string;
  onClose: (userId: string) => void;
}) {
  // Only the canvases you're watching show here, as floating windows you can drag around;
  // everyone's canvas is also on the surface next to yours. The last one touched is on top.
  const [front, setFront] = useState<string | null>(null);
  return (
    <section
      aria-label="Watching"
      data-testid="canvas-peek"
      className="pointer-events-none absolute inset-0 z-[15]"
    >
      {pinned.map((p, i) => (
        <WatchedCanvas
          key={p.userId}
          who={p}
          conn={conn}
          me={me}
          person={person}
          ratio={ratio}
          cascade={i}
          onTop={front === p.userId}
          onFront={() => setFront(p.userId)}
          onClose={() => onClose(p.userId)}
        />
      ))}
    </section>
  );
}

const MAX_PINS = 2;

/**
 * A canvas you're watching: their name, a close button, and the canvas following their pen
 * (drag it to look around; it picks the pen up again a few seconds later).
 */
function WatchedCanvas({
  who,
  conn,
  me,
  person,
  ratio,
  cascade,
  onTop,
  onFront,
  onClose,
}: {
  who: RoomParticipantDTO;
  conn: RoomConnection;
  me: Me;
  person: (id: string) => { name: string; color: string } | null;
  ratio: string;
  /** Its place in the stack when it opens: each one a little lower and to the left. */
  cascade: number;
  onTop: boolean;
  onFront: () => void;
  onClose: () => void;
}) {
  const card = useRef<HTMLDivElement>(null);
  // Where it has been dragged to, relative to where it opened (CSS px).
  const offset = useRef({ x: -cascade * 28, y: cascade * 48 });
  const drag = useRef<{
    id: number;
    sx: number;
    sy: number;
    ox: number;
    oy: number;
    min: { x: number; y: number };
    max: { x: number; y: number };
  } | null>(null);
  const frame = useRef(0);
  const [dragging, setDragging] = useState(false);
  const apply = () => {
    frame.current = 0;
    const el = card.current;
    if (el) el.style.transform = `translate3d(${offset.current.x}px, ${offset.current.y}px, 0)`;
  };
  useEffect(() => {
    apply();
    return () => cancelAnimationFrame(frame.current);
  }, []);
  // Keep it on screen when the window shrinks.
  useEffect(() => {
    const onResize = () => {
      const el = card.current;
      if (!el) return;
      const b = el.getBoundingClientRect();
      const o = offset.current;
      o.x += Math.min(0, window.innerWidth - 8 - b.right) + Math.max(0, 8 - b.left);
      o.y += Math.min(0, window.innerHeight - 8 - b.bottom) + Math.max(0, 8 - b.top);
      apply();
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    onFront();
    if (e.button !== 0 || (e.target as HTMLElement).closest("button")) return;
    const el = card.current;
    if (!el) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const b = el.getBoundingClientRect();
    const o = offset.current;
    // It may go anywhere as long as its header stays on screen.
    drag.current = {
      id: e.pointerId,
      sx: e.clientX,
      sy: e.clientY,
      ox: o.x,
      oy: o.y,
      min: { x: o.x + 8 - b.left, y: o.y + 8 - b.top },
      max: { x: o.x + window.innerWidth - 8 - b.right, y: o.y + window.innerHeight - 52 - b.top },
    };
    setDragging(true);
  };
  const onPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const clamp = (v: number, lo: number, hi: number) =>
      Math.min(Math.max(v, lo), Math.max(lo, hi));
    offset.current = {
      x: clamp(d.ox + e.clientX - d.sx, d.min.x, d.max.x),
      y: clamp(d.oy + e.clientY - d.sy, d.min.y, d.max.y),
    };
    if (!frame.current) frame.current = requestAnimationFrame(apply);
  };
  const onPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (drag.current?.id !== e.pointerId) return;
    drag.current = null;
    setDragging(false);
  };
  return (
    <div
      ref={card}
      aria-label={`${who.name}'s canvas`}
      data-testid="pinned-canvas"
      data-dragging={dragging ? "true" : undefined}
      onPointerDownCapture={onFront}
      className={cn(
        "pointer-events-auto absolute flex flex-col rounded-panel bg-paper p-1.5 will-change-transform",
        "top-[128px] right-2 w-[min(46vw,260px)] min-[1600px]:right-[372px] md:top-[134px] md:right-3 md:w-[340px] lg:right-[332px]",
        "shadow-[0_10px_30px_-14px_rgba(16,16,20,0.35)] transition-shadow duration-200",
        "data-[dragging=true]:shadow-[0_24px_60px_-18px_rgba(16,16,20,0.55)]",
        onTop ? "z-[2]" : "z-[1]",
      )}
    >
      <div className="pop-in">
        <div
          className="flex min-w-0 cursor-grab touch-none items-center gap-1 pb-1.5 select-none active:cursor-grabbing"
          data-testid="watch-drag"
          title="Drag to move"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
        >
          <span className="flex min-w-0 flex-1 items-center gap-1.5 px-1.5 text-[12.5px] font-bold">
            <span className="relative flex size-2.5 shrink-0" aria-hidden>
              <span
                className="absolute inline-flex size-full animate-ping rounded-full opacity-60"
                style={{ background: who.color }}
              />
              <span
                className="relative inline-flex size-2.5 rounded-full"
                style={{ background: who.color }}
              />
            </span>
            <span className="truncate">{who.name}</span>
          </span>
          <button
            type="button"
            onClick={onClose}
            aria-label={`Close ${who.name}'s canvas`}
            title="Close"
            className={iconButtonClasses()}
          >
            <X size={15} />
          </button>
        </div>
        <div
          className="relative max-h-[min(60vh,520px)] overflow-hidden rounded-[18px] bg-[#e9e9f1]"
          style={{ aspectRatio: ratio }}
        >
          <WhenVisible>
            <MiniCanvas
              canvasId={who.canvasId!}
              conn={conn}
              me={me}
              person={person}
              follow={who.userId}
            />
          </WhenVisible>
        </div>
      </div>
    </div>
  );
}

/** How long following waits after you drag a watched canvas yourself. */
const FOLLOW_HOLD_MS = 4_000;

/** A small, view-only live canvas (pan and pinch to look around). */
export function MiniCanvas({
  canvasId,
  conn,
  me,
  person,
  follow = null,
  onStopFollow,
  authors = null,
  maxDpr,
  budgeted = false,
  still = false,
  roomId,
}: {
  canvasId: string;
  /** Null once the room has expired (then give `roomId`): the drawing as last saved. */
  conn: RoomConnection | null;
  roomId?: string;
  me: Me;
  person: (id: string) => { name: string; color: string } | null;
  /** A picture, like a canvas card: the whole drawing, fitted; no panning or zooming, and
   * swipes and the wheel scroll the page. */
  still?: boolean;
  follow?: string | null;
  onStopFollow?: () => void;
  /** Only these people's strokes (null: everyone's). */
  authors?: readonly string[] | null;
  /** Pixel ratio cap for previews shown small (see Studio `maxDpr`). */
  maxDpr?: number;
  /**
   * Takes a slot from the page's WebGL budget (`lib/drawing/gl-budget.ts`); without one it
   * shows the last saved thumbnail until a slot frees up. For the many small previews.
   */
  budgeted?: boolean;
}) {
  const project = useProject(canvasId);
  const live = useLiveSlot(budgeted);
  if (project.data && !live) {
    const thumb = project.data.thumbnailUrl;
    return (
      <div className="relative size-full" data-testid="peek-paused">
        {thumb && (
          // eslint-disable-next-line @next/next/no-img-element -- a same-origin API image, already sized
          <img
            src={thumb}
            alt={`${project.data.name}, last saved`}
            className="absolute inset-0 size-full object-contain"
          />
        )}
      </div>
    );
  }
  if (!project.data) {
    return (
      <div className="flex size-full items-center justify-center">
        <Spinner size={18} className="text-dim" label="Loading" />
      </div>
    );
  }
  return (
    <MiniCanvasInner
      project={project.data}
      conn={conn}
      me={me}
      person={person}
      follow={follow}
      onStopFollow={onStopFollow}
      authors={authors}
      maxDpr={maxDpr}
      still={still}
      roomId={conn?.id ?? roomId ?? ""}
    />
  );
}

function MiniCanvasInner({
  project,
  conn,
  me,
  person,
  follow,
  onStopFollow,
  authors,
  maxDpr,
  still = false,
  roomId,
}: {
  project: ProjectDTO;
  still?: boolean;
  roomId: string;
  conn: RoomConnection | null;
  me: Me;
  person: (id: string) => { name: string; color: string } | null;
  follow: string | null;
  onStopFollow?: () => void;
  authors: readonly string[] | null;
  maxDpr?: number;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const liveRef = useRef<HTMLCanvasElement>(null);
  const [studio] = useState(
    () =>
      new Studio({
        project: { ...project, role: "viewer" },
        userId: me.id,
        room: { roomId, connection: conn, person },
        keyboard: false,
        maxDpr,
      }),
  );
  const state = useSyncExternalStore(studio.subscribe, studio.getState, studio.getState);
  useEffect(() => {
    studio.setLiveOverlay(liveRef.current);
    void studio.start(canvasRef.current!);
    return () => void studio.dispose();
  }, [studio]);
  const authorsKey = authors ? authors.join(",") : null;
  useEffect(() => {
    studio.setAuthors(authorsKey === null ? null : authorsKey.split(",").filter(Boolean));
  }, [studio, authorsKey]);
  // Follow mode: glide to each new point of their stroke in progress.
  // Dragging the view to look around pauses following for a few seconds.
  const heldUntil = useRef(0);
  useEffect(() => {
    if (!follow || !conn) return;
    const off = conn.onLive(
      project.id,
      (s) => {
        if (s.userId !== follow || s.pts.length < 3) return;
        if (Date.now() < heldUntil.current) return;
        studio.followPoint(s.pts[s.pts.length - 3], s.pts[s.pts.length - 2]);
      },
      project.canvasEpoch ?? 0,
    );
    return () => {
      off();
      studio.stopFollow(true);
    };
  }, [follow, conn, project.id, project.canvasEpoch, studio]);
  return (
    <>
      <canvas
        ref={canvasRef}
        className={cn(
          "absolute inset-0 size-full",
          still ? "pointer-events-none" : "cursor-grab touch-none active:cursor-grabbing",
        )}
        role="img"
        aria-label={`${project.name}, drawn live`}
        data-testid="peek-artboard"
        data-status={state.status}
        data-following={follow ? "true" : undefined}
        onPointerDown={() => {
          if (!follow) return;
          heldUntil.current = Date.now() + FOLLOW_HOLD_MS;
          studio.stopFollow();
          onStopFollow?.();
        }}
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
  const [index, setIndex] = useState(0);
  const carousel = useRef<HTMLDivElement>(null);
  return (
    <main className="min-h-dvh bg-daylight px-3 py-6 sm:px-6" data-testid="room-gallery">
      <div className="mx-auto max-w-5xl">
        <Link
          href="/canvas"
          className="inline-flex items-center gap-1.5 rounded-full bg-paper px-4 py-2 text-[14px] font-semibold"
        >
          <ArrowLeft size={16} aria-hidden /> Your canvases
        </Link>
        <div className={cn("mt-4 rounded-slab px-6 py-8 sm:px-10", MODE_TINT[room.mode])}>
          <p className="text-[13px] font-semibold">{room.name}</p>
          <h1 className={headingClasses("page", "mt-1")}>
            {room.mode === "relay" ? "That's a wrap!" : "Room ended"}
          </h1>
          <p className="mt-3 max-w-xl text-[15px] font-medium">
            {room.mode === "relay"
              ? "Every canvas went around the room. Each one stays with the person who started it; everyone else can still look."
              : "Your canvases are saved on your Canvases page."}
          </p>
          <div className="mt-5 flex flex-wrap gap-2">
            <PlayAgain conn={conn} room={room} me={me} />
          </div>
        </div>
        <div ref={carousel} className="scroll-mt-4">
          <ResultsCarousel
            canvases={canvases}
            index={index}
            onIndex={setIndex}
            room={room}
            me={me}
            conn={conn}
            person={person}
          />
        </div>
        <h2 className={headingClasses("section", "mt-8 mb-3 px-1")}>All the canvases</h2>
        <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {canvases.map((p, i) => (
            <GalleryCard
              key={p.canvasId}
              onShow={() => {
                setIndex(i);
                carousel.current?.scrollIntoView({ behavior: "smooth", block: "start" });
              }}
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

/** Everyone who drew on a canvas, in turn order (relay), or just its owner. */
function artistsOf(room: RoomDTO, participant: RoomParticipantDTO): RoomParticipantDTO[] {
  if (room.mode !== "relay") return [participant];
  const n = room.participants.length;
  const j = room.participants.findIndex((p) => p.canvasId === participant.canvasId);
  return Array.from({ length: room.totalRounds }, (_, r) => {
    for (let i = 0; i < n; i++) if (canvasIndexFor(i, r, n) === j) return room.participants[i];
    return null;
  }).filter(
    (p, i, a): p is RoomParticipantDTO => !!p && a.findIndex((q) => q?.userId === p.userId) === i,
  );
}

/**
 * The results, one big canvas at a time: arrows, dots, swipe or the arrow keys. Only the
 * slide on show and its neighbours hold a live canvas.
 */
function ResultsCarousel({
  canvases,
  index,
  onIndex,
  room,
  me,
  conn,
  person,
}: {
  canvases: RoomParticipantDTO[];
  index: number;
  onIndex: (i: number) => void;
  room: RoomDTO;
  me: Me;
  conn: RoomConnection;
  person: (id: string) => { name: string; color: string } | null;
}) {
  const n = canvases.length;
  const go = (i: number) => onIndex(Math.max(0, Math.min(n - 1, i)));
  const swipe = useRef<{ x: number; id: number } | null>(null);
  const ratio = `${room.settings.canvasWidth} / ${room.settings.canvasHeight}`;
  const current = canvases[index];
  // "How it was made" (relay): step k shows the strokes of the first k+1 artists; null = all.
  const artists = current && room.mode === "relay" ? artistsOf(room, current) : [];
  const [step, setStep] = useState<number | null>(null);
  // "Play it back": the timelapse plays over the picture, every line as it was drawn.
  const [playing, setPlaying] = useState(false);
  const [stepsFor, setStepsFor] = useState(index);
  if (stepsFor !== index) {
    setStepsFor(index);
    setStep(null);
    setPlaying(false);
  }
  const shownAuthors = step === null ? null : artists.slice(0, step + 1).map((a) => a.userId);
  return (
    <section
      aria-roledescription="carousel"
      aria-label="Results"
      data-testid="results-carousel"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft") go(index - 1);
        else if (e.key === "ArrowRight") go(index + 1);
        else return;
        e.preventDefault();
      }}
      className={cardClasses({
        padding: "none",
        className: "mt-6 scroll-mt-4 p-3 outline-offset-4 sm:p-4",
      })}
    >
      <div
        className="relative touch-pan-y overflow-hidden rounded-panel"
        onPointerDown={(e) => {
          swipe.current = { x: e.clientX, id: e.pointerId };
        }}
        onPointerUp={(e) => {
          const s = swipe.current;
          swipe.current = null;
          if (!s || s.id !== e.pointerId) return;
          const dx = e.clientX - s.x;
          if (Math.abs(dx) > 48) go(index + (dx < 0 ? 1 : -1));
        }}
        onPointerCancel={() => (swipe.current = null)}
      >
        <ul
          className="flex transition-transform duration-500 ease-[cubic-bezier(.2,.9,.3,1)]"
          style={{ transform: `translateX(-${index * 100}%)` }}
        >
          {canvases.map((p, i) => (
            <li
              key={p.canvasId}
              aria-roledescription="slide"
              aria-label={`${i + 1} of ${n}: ${p.userId === me.id ? "Your canvas" : `${p.name}'s canvas`}`}
              aria-hidden={i !== index}
              data-testid="results-slide"
              className="flex w-full shrink-0 justify-center bg-[#e9e9f1] px-3 py-4 sm:py-6"
            >
              <div
                className={cn(
                  "pointer-events-none relative max-h-[56vh] w-full overflow-hidden rounded-[16px] transition-[scale,opacity] duration-500",
                  i === index ? "scale-100 opacity-100" : "scale-[.92] opacity-40",
                )}
                style={{
                  aspectRatio: ratio,
                  maxWidth: `calc(56vh * ${room.settings.canvasWidth} / ${room.settings.canvasHeight})`,
                }}
              >
                {Math.abs(i - index) <= 1 && p.canvasId && (
                  <MiniCanvas
                    canvasId={p.canvasId}
                    conn={conn}
                    me={me}
                    person={person}
                    authors={i === index ? shownAuthors : null}
                  />
                )}
              </div>
            </li>
          ))}
        </ul>
        {playing && current?.canvasId && (
          <TimelapsePlayer
            canvasId={current.canvasId}
            artists={timelapseArtists(room)}
            turns={room.mode === "relay" ? room.totalRounds : undefined}
            onEnd={() => setPlaying(false)}
          />
        )}
        {n > 1 && (
          <>
            <button
              type="button"
              onClick={() => go(index - 1)}
              disabled={index === 0}
              aria-label="Previous canvas"
              className={iconButtonClasses({
                variant: "paper",
                className:
                  "absolute top-1/2 left-2 -translate-y-1/2 shadow-[0_4px_14px_rgba(16,16,20,0.15)] disabled:opacity-0",
              })}
            >
              <ChevronLeft size={20} />
            </button>
            <button
              type="button"
              onClick={() => go(index + 1)}
              disabled={index === n - 1}
              aria-label="Next canvas"
              className={iconButtonClasses({
                variant: "paper",
                className:
                  "absolute top-1/2 right-2 -translate-y-1/2 shadow-[0_4px_14px_rgba(16,16,20,0.15)] disabled:opacity-0",
              })}
            >
              <ChevronRight size={20} />
            </button>
          </>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-3 px-2 pt-3">
        <div key={current?.canvasId} className="pop-in min-w-0 flex-1">
          <p className="truncate text-[17px] font-extrabold" aria-live="polite">
            {current?.userId === me.id ? "Your canvas" : `${current?.name}'s canvas`}
          </p>
          {current && (
            <p className="truncate text-[13px] text-dim">
              {room.mode === "relay"
                ? `Drawn by ${artistsOf(room, current)
                    .map((a) => a.name)
                    .join(" → ")}`
                : `By ${current.name}`}
            </p>
          )}
        </div>
        {current?.canvasId && (
          <TimelapseButton
            key={`timelapse-${current.canvasId}`}
            canvasId={current.canvasId}
            title={current.userId === me.id ? "Your canvas" : `${current.name}'s canvas`}
            artists={timelapseArtists(room)}
            turns={room.mode === "relay" ? room.totalRounds : undefined}
          />
        )}
        {n > 1 && (
          <div className="flex items-center gap-2" role="group" aria-label="Pages">
            <span
              className="text-[12px] font-bold text-dim tabular-nums"
              data-testid="results-page"
            >
              {index + 1} / {n}
            </span>
            <div className="flex gap-1.5">
              {canvases.map((p, i) => (
                <button
                  key={p.canvasId}
                  type="button"
                  onClick={() => go(i)}
                  aria-label={`Show ${p.userId === me.id ? "your" : `${p.name}'s`} canvas`}
                  aria-current={i === index}
                  className={cn(
                    "h-2.5 rounded-full transition-[width,background-color] duration-300",
                    i === index ? "w-6" : "w-2.5 bg-elev hover:bg-dim/40",
                  )}
                  style={i === index ? { background: p.color } : undefined}
                />
              ))}
            </div>
          </div>
        )}
      </div>
      {artists.length > 1 && (
        <div
          className="mx-2 mt-3 flex flex-wrap items-center gap-2 rounded-[20px] bg-daylight p-2"
          data-testid="made-steps"
        >
          <span className="px-1.5 text-[12px] font-bold text-dim">How it was made</span>
          <ol className="flex flex-wrap items-center gap-1.5">
            {artists.map((a, i) => {
              const active = (step ?? artists.length - 1) === i;
              return (
                <li key={a.userId} className="flex items-center gap-1.5">
                  {i > 0 && <ChevronRight size={14} className="text-dim" aria-hidden />}
                  <button
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      setPlaying(false);
                      setStep(i === artists.length - 1 ? null : i);
                    }}
                    className={cn(
                      "flex h-11 items-center gap-1.5 rounded-full px-3.5 text-[13px] font-bold transition-colors",
                      active ? "bg-midnight text-paper" : "bg-paper hover:bg-elev",
                    )}
                  >
                    <span
                      className="flex size-4.5 items-center justify-center rounded-full text-[10px] text-midnight"
                      style={{ background: a.color }}
                      aria-hidden
                    >
                      {i + 1}
                    </span>
                    {a.userId === me.id ? "You" : a.name}
                    <span className="font-semibold opacity-70">
                      {i === 0 ? "started it" : "added"}
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
          <button
            type="button"
            onClick={() => {
              setStep(null);
              setPlaying(!playing);
            }}
            data-testid="made-play"
            className="ml-auto flex h-11 items-center gap-1.5 rounded-full bg-sunshine px-4 text-[13px] font-bold active:scale-95"
          >
            {playing ? <Pause size={13} aria-hidden /> : <Play size={13} aria-hidden />}
            {playing ? "Stop" : "Play it back"}
          </button>
        </div>
      )}
    </section>
  );
}

function GalleryCard({
  participant,
  me,
  room,
  conn,
  person,
  onShow,
}: {
  /** Show this canvas big in the carousel. */
  onShow: () => void;
  participant: RoomParticipantDTO;
  me: Me;
  room: RoomDTO;
  conn: RoomConnection;
  person: (id: string) => { name: string; color: string } | null;
}) {
  const mine = participant.userId === me.id;
  const artists = artistsOf(room, participant);
  return (
    <li
      className={cardClasses({ radius: "card", padding: "none", className: "overflow-hidden" })}
      data-testid="gallery-card"
    >
      {/* The real artwork, rendered live (thumbnails can lag the last stroke). */}
      <div className="relative aspect-[4/3] bg-[#e9e9f1]">
        <WhenVisible>
          <MiniCanvas canvasId={participant.canvasId!} conn={conn} me={me} person={person} />
        </WhenVisible>
        <button
          type="button"
          onClick={onShow}
          aria-label={`Show ${mine ? "your" : `${participant.name}'s`} canvas big`}
          title="Show big"
          className={iconButtonClasses({ variant: "paper", className: "absolute top-2 right-2" })}
        >
          <Maximize2 size={15} />
        </button>
      </div>
      <div className="flex items-center gap-3 p-4">
        <div className="min-w-0 flex-1">
          <p className="truncate text-[15px] font-bold">
            {mine ? "Your canvas" : `${participant.name}'s canvas`}
          </p>
          <p className="truncate text-[12px] text-dim">
            {room.mode === "relay"
              ? `Drawn by ${artists.map((a) => a.name).join(" → ")}`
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
