"use client";

import Link from "next/link";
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
  Loader2,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  Pause,
  Pin,
  PinOff,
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
import { MODE_COPY } from "./mode-art";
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
        <Link href="/canvas" className={buttonClasses({ className: "mt-6" })}>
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
          <Link href="/canvas" className={buttonClasses({ className: "mt-6" })}>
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

  // At most two pinned at once; the newest pin pushes out the oldest.
  const [chosen, setChosen] = useState<string[]>([]);
  const [follow, setFollow] = useState<string | null>(null);
  const pins = chosen.filter((id) => others.some((o) => o.userId === id));
  const pin = (id: string) =>
    setChosen((cur) => [...cur.filter((x) => x !== id), id].slice(-MAX_PINS));
  const unpin = (id: string) => {
    setChosen((cur) => cur.filter((x) => x !== id));
    if (follow === id) setFollow(null);
  };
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
              onPin={(id) => (pins.includes(id) ? unpin(id) : pin(id))}
              onWatch={(id) => {
                if (!pins.includes(id)) pin(id);
                setFollow(id);
              }}
            />
          )}
          {pins.length > 0 && (
            <CanvasPeek
              conn={conn}
              me={me}
              person={person}
              pinned={pins.map((id) => others.find((o) => o.userId === id)!)}
              follow={follow}
              ratio={`${width} / ${height}`}
              onFollow={setFollow}
              onUnpin={unpin}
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
function SurfaceCanvases({
  studio,
  conn,
  me,
  person,
  people,
  width,
  height,
  pins,
  onPin,
  onWatch,
}: {
  studio: Studio;
  conn: RoomConnection;
  me: Me;
  person: (id: string) => { name: string; color: string } | null;
  /** Everyone with a canvas, you first. */
  people: RoomParticipantDTO[];
  width: number;
  height: number;
  pins: string[];
  onPin: (userId: string) => void;
  onWatch: (userId: string) => void;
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
      chip.style.transform = `translate(${Math.round(x)}px, ${Math.round(y - 38)}px)`;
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
                    <MiniCanvas canvasId={p.canvasId!} conn={conn} me={me} person={person} />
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
              className="group absolute top-0 left-0 flex h-8 max-w-[260px] items-center gap-1 rounded-full bg-paper py-1 pr-1 pl-2.5 text-[12px] font-bold shadow-[0_2px_8px_rgba(16,16,20,0.1)] data-[compact=true]:size-6 data-[compact=true]:justify-center data-[compact=true]:p-0"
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
              {!you && (
                <span className="flex shrink-0 items-center gap-1 group-data-[compact=true]:hidden">
                  <button
                    type="button"
                    onClick={() => onPin(p.userId)}
                    aria-pressed={pinned}
                    aria-label={pinned ? `Unpin ${p.name}'s canvas` : `Pin ${p.name}'s canvas`}
                    title={pinned ? "Unpin" : "Pin beside your canvas"}
                    className={cn(
                      "flex size-6 shrink-0 items-center justify-center rounded-full",
                      pinned ? "bg-midnight text-paper" : "hover:bg-daylight",
                    )}
                  >
                    {pinned ? <PinOff size={12} /> : <Pin size={12} />}
                  </button>
                  <button
                    type="button"
                    onClick={() => onWatch(p.userId)}
                    aria-label={`Watch ${p.name} live`}
                    title="Watch live: follow their pen"
                    className="flex size-6 shrink-0 items-center justify-center rounded-full hover:bg-daylight"
                  >
                    <Eye size={12} />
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
            <Loader2 size={18} className="animate-spin" aria-hidden /> Opening the canvas…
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
      bar={<RoomBar conn={conn} snap={snap} me={me} drawingOn={owner} />}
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
    { title: "Time's up! Pens down.", sub: `Round ${round} of ${room.totalRounds} is done` },
    { title: "Swapping canvases…", sub: `Passing ${whose(from)} on` },
    { title: "Your turn!", sub: `Now you're adding to ${whose(next)}` },
  ][phase];
  const card = (p: RoomParticipantDTO | undefined, anim: string, testId: string) => (
    <div
      data-testid={testId}
      className="absolute inset-0 m-auto flex h-fit w-full flex-col rounded-[28px] bg-paper p-2 shadow-[0_24px_60px_-20px_rgba(16,16,20,0.55)]"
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
        <h2 className="text-[clamp(1.75rem,4vw,2.5rem)] leading-tight font-extrabold tracking-tight">
          {caption.title}
        </h2>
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
      {isHost && room.status !== "ended" && room.requests.length > 0 && (
        <JoinRequests conn={conn} room={room} />
      )}
      <div
        className="pointer-events-auto top-8 flex max-w-full min-w-0 items-center gap-1.5 rounded-full bg-paper p-1.5 shadow-[0_1px_0_rgba(16,16,20,0.04)]"
        data-testid="room-bar"
      >
        <button
          type="button"
          onClick={copyCode}
          className="flex h-8 shrink-0 items-center gap-1.5 rounded-full bg-daylight px-3 font-mono text-[13px] font-bold tracking-wider hover:bg-elev"
          aria-label={`Room code ${formatRoomCode(room.code)}. Copy code`}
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
                    {room.round + 1 >= room.totalRounds
                      ? "Finish the last round"
                      : "Next round now"}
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
      {room.requests.map((q) => (
        <div
          key={q.userId}
          role="alert"
          className="pop-in flex items-center gap-3 rounded-[24px] bg-midnight p-2.5 pl-3 text-paper shadow-[0_12px_32px_-12px_rgba(16,16,20,0.5)]"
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
            className="h-9 shrink-0 rounded-full px-3 text-[13px] font-bold text-paper/80 hover:bg-paper/10 disabled:opacity-50"
          >
            Decline
          </button>
          <button
            type="button"
            disabled={busy === q.userId}
            onClick={() => void decide(q.userId, q.name, "admit")}
            className="flex h-9 shrink-0 items-center gap-1 rounded-full bg-sunshine px-3.5 text-[13px] font-bold text-midnight active:scale-95 disabled:opacity-50"
          >
            {busy === q.userId && <Loader2 size={14} className="animate-spin" aria-hidden />}
            Admit
          </button>
        </div>
      ))}
    </section>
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
  me,
  person,
  pinned,
  follow,
  ratio,
  onFollow,
  onUnpin,
}: {
  conn: RoomConnection;
  me: Me;
  person: (id: string) => { name: string; color: string } | null;
  pinned: RoomParticipantDTO[];
  follow: string | null;
  /** The room's canvas shape, "W / H". */
  ratio: string;
  onFollow: (userId: string | null) => void;
  onUnpin: (userId: string) => void;
}) {
  // Only pinned canvases show here; everyone's canvas is on the surface next to yours.
  const [wide, setWide] = useState(false);
  return (
    <section
      aria-label="Pinned canvases"
      data-testid="canvas-peek"
      className={cn(
        "pointer-events-none absolute z-[15] flex flex-col gap-2.5 overflow-y-auto overscroll-contain",
        "top-[128px] right-2 max-h-[46vh] w-[46vw] max-w-[260px]",
        "min-[1600px]:right-[372px] md:top-[134px] md:right-3 md:bottom-20 md:max-h-none md:max-w-none lg:right-[332px]",
        wide ? "md:w-[min(50vw,820px)]" : "md:w-[340px]",
      )}
    >
      {pinned.map((p, i) => (
        <PeerCanvas
          key={p.userId}
          who={p}
          conn={conn}
          me={me}
          person={person}
          ratio={ratio}
          following={follow === p.userId}
          onFollow={(on) => onFollow(on ? p.userId : null)}
          onUnpin={() => onUnpin(p.userId)}
          wide={wide}
          onWide={i === 0 ? () => setWide((w) => !w) : undefined}
        />
      ))}
    </section>
  );
}

const MAX_PINS = 2;

/**
 * Someone else's canvas, live. Pinned ones stay at the top of the column. "Watching live"
 * follows the person's pen: the view glides to wherever they draw (tap again, or drag, to stop).
 */
function PeerCanvas({
  who,
  conn,
  me,
  person,
  ratio,
  following,
  onFollow,
  onUnpin,
  wide,
  onWide,
}: {
  who: RoomParticipantDTO;
  conn: RoomConnection;
  me: Me;
  person: (id: string) => { name: string; color: string } | null;
  ratio: string;
  following: boolean;
  onFollow: (on: boolean) => void;
  onUnpin: () => void;
  wide: boolean;
  onWide?: () => void;
}) {
  return (
    <div
      aria-label={`${who.name}'s canvas`}
      data-testid="pinned-canvas"
      className="pointer-events-auto flex scroll-mt-11 flex-col overflow-hidden rounded-[24px] bg-paper p-1.5"
    >
      <div className="flex min-w-0 items-center gap-1 pb-1.5">
        <span className="flex min-w-0 flex-1 items-center gap-1.5 px-1.5 text-[12.5px] font-bold">
          <span
            className="size-2.5 shrink-0 rounded-full"
            style={{ background: who.color }}
            aria-hidden
          />
          <span className="truncate">{who.name}</span>
          <Pin size={12} className="shrink-0 text-dim" aria-label="Pinned" />
        </span>
        <button
          type="button"
          onClick={onUnpin}
          aria-label={`Unpin ${who.name}'s canvas`}
          title="Unpin"
          className="flex size-7 shrink-0 items-center justify-center rounded-full hover:bg-daylight"
        >
          <PinOff size={14} />
        </button>
        {onWide && (
          <button
            type="button"
            onClick={onWide}
            aria-label={wide ? "Make smaller" : "Make bigger"}
            title={wide ? "Make smaller" : "Make bigger"}
            className="flex size-7 shrink-0 items-center justify-center rounded-full hover:bg-daylight max-md:hidden"
          >
            {wide ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </button>
        )}
      </div>
      <div
        className="relative max-h-[60vh] overflow-hidden rounded-[18px] bg-[#e9e9f1]"
        style={{ aspectRatio: ratio }}
      >
        <WhenVisible>
          <MiniCanvas
            canvasId={who.canvasId!}
            conn={conn}
            me={me}
            person={person}
            follow={following ? who.userId : null}
            onStopFollow={() => onFollow(false)}
          />
        </WhenVisible>
        <button
          type="button"
          onClick={() => onFollow(!following)}
          aria-pressed={following}
          data-testid="watch-live"
          title={following ? "Stop following" : `Follow ${who.name}'s pen`}
          className={cn(
            "absolute bottom-1.5 left-1.5 flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-bold transition-colors",
            following ? "bg-midnight text-paper" : "bg-paper/90 hover:bg-paper",
          )}
        >
          <span className="relative flex size-2" aria-hidden>
            <span className="absolute inline-flex size-full animate-ping rounded-full bg-tangerine opacity-70" />
            <span className="relative inline-flex size-2 rounded-full bg-tangerine" />
          </span>
          {following ? `Following ${who.name}` : "Watching live"}
          <Eye size={11} aria-hidden />
        </button>
      </div>
    </div>
  );
}

/** A small, view-only live canvas (pan and pinch to look around). */
function MiniCanvas({
  canvasId,
  conn,
  me,
  person,
  follow = null,
  onStopFollow,
}: {
  canvasId: string;
  conn: RoomConnection;
  me: Me;
  person: (id: string) => { name: string; color: string } | null;
  follow?: string | null;
  onStopFollow?: () => void;
}) {
  const project = useProject(canvasId);
  if (!project.data) {
    return (
      <div className="flex size-full items-center justify-center">
        <Loader2 size={18} className="animate-spin text-dim" aria-label="Loading" />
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
}: {
  project: ProjectDTO;
  conn: RoomConnection;
  me: Me;
  person: (id: string) => { name: string; color: string } | null;
  follow: string | null;
  onStopFollow?: () => void;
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
  // Follow mode: glide to each new point of their stroke in progress.
  useEffect(() => {
    if (!follow) return;
    const off = conn.onLive(project.id, (s) => {
      if (s.userId !== follow || s.pts.length < 3) return;
      studio.followPoint(s.pts[s.pts.length - 3], s.pts[s.pts.length - 2]);
    });
    return () => {
      off();
      studio.stopFollow(true);
    };
  }, [follow, conn, project.id, studio]);
  return (
    <>
      <canvas
        ref={canvasRef}
        className="absolute inset-0 size-full cursor-grab touch-none active:cursor-grabbing"
        role="img"
        aria-label={`${project.name}, drawn live`}
        data-testid="peek-artboard"
        data-status={state.status}
        data-following={follow ? "true" : undefined}
        onPointerDown={() => follow && onStopFollow?.()}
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
        <div className={cn("mt-4 rounded-[32px] px-6 py-8 sm:px-10", MODE_COPY[room.mode].bg)}>
          <p className="text-[13px] font-semibold">{room.name}</p>
          <h1 className="mt-1 text-[clamp(2rem,5vw,3.5rem)] leading-none font-extrabold tracking-tight">
            {room.mode === "relay" ? "That's a wrap!" : "Room ended"}
          </h1>
          <p className="mt-3 max-w-xl text-[15px] font-medium">
            {room.mode === "relay"
              ? "Every canvas went around the room. Each one stays with the person who started it; everyone else can still look."
              : "Your canvases are saved on your Canvases page."}
          </p>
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
        <h2 className="mt-8 mb-3 px-1 text-lg font-extrabold tracking-tight">All the canvases</h2>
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
      className="mt-6 scroll-mt-4 rounded-[32px] bg-paper p-3 outline-offset-4 sm:p-4"
    >
      <div
        className="relative touch-pan-y overflow-hidden rounded-[24px]"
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
                  <MiniCanvas canvasId={p.canvasId} conn={conn} me={me} person={person} />
                )}
              </div>
            </li>
          ))}
        </ul>
        {n > 1 && (
          <>
            <button
              type="button"
              onClick={() => go(index - 1)}
              disabled={index === 0}
              aria-label="Previous canvas"
              className="absolute top-1/2 left-2 flex size-11 -translate-y-1/2 items-center justify-center rounded-full bg-paper shadow-[0_4px_14px_rgba(16,16,20,0.15)] transition-opacity active:scale-95 disabled:opacity-0"
            >
              <ChevronLeft size={20} />
            </button>
            <button
              type="button"
              onClick={() => go(index + 1)}
              disabled={index === n - 1}
              aria-label="Next canvas"
              className="absolute top-1/2 right-2 flex size-11 -translate-y-1/2 items-center justify-center rounded-full bg-paper shadow-[0_4px_14px_rgba(16,16,20,0.15)] transition-opacity active:scale-95 disabled:opacity-0"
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
    <li className="overflow-hidden rounded-[28px] bg-paper" data-testid="gallery-card">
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
          className="absolute top-2 right-2 flex size-9 items-center justify-center rounded-full bg-paper/90 hover:bg-paper"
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
