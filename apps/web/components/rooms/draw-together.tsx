"use client";

import Link from "@/components/i18n/link";
import { useRouter } from "@/lib/i18n/navigation";
import { useId, useLayoutEffect, useState } from "react";
import { ArrowRight, Check, Clock, Link2, Minus, PencilLine, Plus, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { FieldError, Input, Label } from "@/components/ui/field";
import { ApiError } from "@/lib/api/errors";
import { BACKGROUND_SWATCHES } from "@/lib/projects/constants";
import {
  codeInputComplete,
  formatCodeInput,
  formatRoomCode,
  normalizeRoomCode,
} from "@/lib/rooms/codes";
import {
  GAME_MODES,
  isGameMode,
  MIN_PLAYERS,
  ROOM_MODES,
  ROUND_SECONDS_DEFAULT,
  ROUND_SECONDS_STEPS,
  type RoomMode,
} from "@/lib/rooms/constants";
import { roomsApi, useMyRooms } from "@/lib/rooms/client";
import type { RoomDTO } from "@/lib/rooms/schemas";
import { roomNudge } from "@/lib/rooms/reminders";
import { cn } from "@/lib/utils";
import { luminance, parseHex } from "@/lib/drawing/color";
import { DRAW_MODES, phaseLabel } from "@/lib/games/labels";
import {
  RECOMMENDED_SIZE,
  ROOM_CANVAS_SIZES,
  roomCanvasSize,
  type RoomCanvasSizeId,
} from "@/lib/rooms/canvas-sizes";
import { ModeArt, MODE_TINT } from "./mode-art";
import { useLocale, useMessages } from "@/lib/i18n/client";
import { format, plural } from "@/lib/i18n/format";
import type { Messages } from "@/lib/i18n/messages";
import { RoomContextMenu, RoomMenuButton, useRoomActions } from "./room-card-menu";
import { Sparkles, type Sparkle } from "@/components/sparkles";
import { iconButtonClasses } from "@/components/ui/icon-button";
import { Spinner } from "@/components/ui/spinner";
import { headingClasses } from "@/components/ui/typography";
import { cardClasses } from "@/components/ui/card";

/** A few coloured stars between the heading and the code box. */
const TOGETHER_STARS: Sparkle[] = [
  { x: 47, y: 7, size: 18, color: "var(--sunshine)", delay: 0.4 },
  { x: 55, y: 16, size: 11, color: "var(--bubblegum)", delay: 1.5 },
  { x: 62, y: 5, size: 14, color: "var(--sky)", delay: 2.2 },
];

/**
 * The canvases page's "Draw together" section: start a room, join one with a code, and jump back
 * into rooms you're already in.
 */
export function CanvasTogether({ me = null }: { me?: string | null }) {
  const [open, setOpen] = useState<RoomMode | null>(null);
  const m_ = useMessages();
  const t = m_.together;
  // Next keeps this page mounted but hidden while you're in a room (cacheComponents uses
  // <Activity>), so close the "Start a room" dialog on the way out: coming back shows the
  // page fresh, not the dialog still spinning on "Create room".
  useLayoutEffect(() => () => setOpen(null), []);
  return (
    <section
      aria-labelledby="together-h"
      className={cardClasses({
        padding: "none",
        className: "reveal relative mt-3 overflow-hidden p-5 sm:p-7",
      })}
      data-testid="draw-together"
    >
      <Sparkles stars={TOGETHER_STARS} className="max-md:hidden" />
      <div className="relative flex flex-wrap items-start justify-between gap-4">
        <div className="max-w-xl">
          <p className="inline-flex items-center gap-1.5 rounded-full bg-sunshine px-3 py-1 text-[13px] font-semibold">
            <Users size={14} aria-hidden /> {t.badge}
          </p>
          <h2 id="together-h" className={headingClasses("title", "mt-3 sm:text-3xl")}>
            {t.heading}
          </h2>
          <p className="mt-1 text-[15px] text-dim">{t.lead}</p>
        </div>
        <JoinByCode />
      </div>

      {(
        [
          [null, DRAW_MODES],
          [t.partyGames, GAME_MODES],
        ] as const
      ).map(([group, modes]) => (
        <div key={group ?? "draw"}>
          {group && (
            <p className="mt-6 flex items-center gap-2 text-[15px] font-bold">
              {group}
              <span className="rounded-full bg-bubblegum px-2 py-0.5 text-[11px] font-bold text-midnight">
                {t.new}
              </span>
            </p>
          )}
          <div className={cn("grid gap-3 sm:grid-cols-3", group ? "mt-3" : "mt-5")}>
            {modes.map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setOpen(m)}
                className="group flex items-center gap-4 rounded-card bg-daylight p-2.5 text-left transition-[transform,background-color] hover:bg-elev active:scale-[0.98] sm:flex-col sm:items-stretch sm:p-3"
                data-testid={`start-${m}`}
              >
                <span
                  className={cn(
                    "flex w-28 shrink-0 items-center justify-center rounded-[22px] px-2 py-1.5 sm:w-full sm:py-4",
                    MODE_TINT[m],
                  )}
                >
                  <ModeArt
                    mode={m}
                    className="transition-transform duration-300 group-hover:scale-[1.04] group-hover:-rotate-2 sm:max-w-[176px]"
                  />
                </span>
                <span className="min-w-0 sm:px-2 sm:pb-2">
                  <span className="flex items-center gap-1.5 text-[17px] font-bold">
                    {m_.modes[m].title}
                    <ArrowRight
                      size={16}
                      aria-hidden
                      className="text-dim transition-transform group-hover:translate-x-0.5 group-hover:text-fg"
                    />
                  </span>
                  <span className="mt-0.5 block text-[13px] leading-snug text-dim">
                    {m_.modes[m].blurb}
                  </span>
                </span>
              </button>
            ))}
          </div>
        </div>
      ))}

      <MyRooms me={me} />
      <CreateRoomDialog mode={open} onOpenChange={(o) => !o && setOpen(null)} />
    </section>
  );
}

function JoinByCode() {
  const id = useId();
  const router = useRouter();
  const t = useMessages().together;
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Hidden (not unmounted) after joining, see CanvasTogether: start empty when you come back
  // instead of showing the old code still "joining".
  useLayoutEffect(
    () => () => {
      setCode("");
      setError(null);
      setBusy(false);
    },
    [],
  );
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const normal = normalizeRoomCode(code);
    if (!normal) {
      setError(t.badCode);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await roomsApi.join(normal);
      // Started rooms: the room page shows "waiting for the host".
      router.push(`/room/${"room" in res ? res.room.code : res.code}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t.joinFailed);
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit} className="w-full sm:w-auto" noValidate>
      <label htmlFor={id} className="mb-1.5 block px-1 text-[13px] font-semibold">
        {t.haveCode}
      </label>
      <div className="flex gap-2">
        <input
          id={id}
          value={code}
          onChange={(e) => {
            setCode(formatCodeInput(e.target.value));
            setError(null);
          }}
          placeholder="K7MQ-2XDP"
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          inputMode="text"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-err` : undefined}
          className="h-11 w-full min-w-0 rounded-full bg-daylight px-5 font-mono text-[15px] tracking-[0.12em] uppercase placeholder:tracking-normal placeholder:text-dim focus:outline-2 focus:outline-midnight sm:w-44"
        />
        <Button type="submit" disabled={busy || !codeInputComplete(code)}>
          {busy ? <Spinner size={16} /> : null}
          {t.join}
        </Button>
      </div>
      {error && (
        <p
          id={`${id}-err`}
          role="alert"
          className="mt-1.5 px-1 text-[13px] font-semibold text-danger"
        >
          {error}
        </p>
      )}
    </form>
  );
}

function roomStatus(
  r: RoomDTO,
  t: Messages["together"],
): { label: string; live: boolean; dot: string } {
  if (r.status === "lobby") return { label: t.status.lobby, live: false, dot: "bg-sunshine" };
  if (r.status === "paused") return { label: t.status.paused, live: false, dot: "bg-dim" };
  if (r.mode === "relay")
    return {
      label: format(t.status.relay, { round: r.round + 1, total: r.totalRounds }),
      live: true,
      dot: "bg-success",
    };
  if (r.game)
    return {
      label: format(t.status.playing, { phase: phaseLabel(r) }),
      live: true,
      dot: "bg-success",
    };
  return { label: t.status.live, live: true, dot: "bg-success" };
}

function MyRooms({ me }: { me: string | null }) {
  const rooms = useMyRooms();
  const locale = useLocale();
  const t = useMessages().together;
  const list = rooms.data ?? [];
  if (list.length === 0) return null;
  return (
    <div className="mt-7" data-testid="my-rooms">
      <div className="mb-3 flex items-baseline justify-between px-1">
        <h3 className={headingClasses("section")}>{t.yourRooms}</h3>
        <span className="rounded-full bg-daylight px-2.5 py-0.5 text-[12px] font-semibold text-dim">
          {plural(locale, t.openRooms, list.length)}
        </span>
      </div>
      <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {list.map((r, i) => (
          <li key={r.id} className="pop-in" style={{ "--i": i } as React.CSSProperties}>
            <RoomCard room={r} me={me} />
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * One of your open rooms: a tinted stage with what is drawn in it now (so two rooms of the
 * same kind look different, and none looks like a mode to start), its status, then the name,
 * a ticket-style code (tap to copy the invite link), who's in, and Open / Rejoin.
 */
/**
 * The room as it looks now: its canvases on their paper (as many as you may see, up to 4),
 * or an empty sheet before anything is drawn.
 */
function RoomStage({ room: r }: { room: RoomDTO }) {
  const t = useMessages().together;
  const paper = r.settings.backgroundColor;
  const shots = r.previews;
  if (shots.length === 0) {
    const dark = luminance(parseHex(paper) ?? 0xffffff) < 0.2;
    return (
      <div
        className="pointer-events-none absolute inset-x-8 top-12 bottom-3 flex items-center justify-center rounded-[14px] shadow-sm"
        style={{ background: paper }}
        data-testid="room-card-empty"
      >
        <span
          className={cn(
            "flex items-center gap-1.5 text-[12.5px] font-semibold",
            dark ? "text-white/60" : "text-midnight/45",
          )}
        >
          <PencilLine size={14} aria-hidden />
          {r.status === "lobby" ? t.notStarted : t.nothingDrawn}
        </span>
      </div>
    );
  }
  return (
    <div
      className={cn(
        "pointer-events-none absolute inset-x-3 top-12 bottom-3 grid gap-2",
        ["grid-cols-1", "grid-cols-2", "grid-cols-3", "grid-cols-2 grid-rows-2"][shots.length - 1],
      )}
    >
      {shots.map((shot) => (
        <div
          key={shot.canvasId}
          className="relative overflow-hidden rounded-[12px] shadow-sm"
          style={{ background: paper }}
        >
          {/* Authenticated, private image served by our API (not optimizable by next/image). */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={shot.url}
            alt=""
            loading="lazy"
            decoding="async"
            className="absolute inset-0 size-full object-contain transition-transform duration-300 group-hover:scale-[1.03]"
            data-testid="room-card-preview"
          />
        </div>
      ))}
    </div>
  );
}

function RoomCard({ room: r, me }: { room: RoomDTO; me: string | null }) {
  const actions = useRoomActions(r, me);
  const locale = useLocale();
  const m_ = useMessages();
  const t = m_.together;
  const st = roomStatus(r, t);
  const host = r.participants.find((p) => p.userId === r.hostId);
  // Up to 4 faces on a roomy card, 3 on a narrow one (the card measures itself, so the
  // Open / Rejoin button always fits), then "+N".
  const count = r.participants.length;
  const shown = r.participants.slice(0, 4);
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(formatRoomCode(r.code));
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      /* clipboard blocked: the code stays readable on the card */
    }
  };
  const href = `/room/${r.code}`;
  // The server's clock, as of when the list came (rooms close on its time, not this device's).
  const [now] = useState(() => Date.parse(r.serverNow));
  const nudge = roomNudge(r, me, now);
  return (
    <>
      <RoomContextMenu room={r} entries={actions.entries}>
        <div
          className={cardClasses({
            tone: "daylight",
            radius: "card",
            padding: "sm",
            className: "lift group @container flex h-full flex-col",
          })}
          data-testid="room-card"
        >
          <div
            className={cn(
              "relative flex h-44 items-end justify-center overflow-hidden rounded-[22px] pb-3",
              MODE_TINT[r.mode],
            )}
          >
            <Link href={href} tabIndex={-1} aria-hidden className="absolute inset-0" />
            <RoomStage room={r} />
            <span className="pointer-events-none absolute top-2.5 left-2.5 inline-flex items-center gap-1.5 rounded-full bg-paper px-2.5 py-1 text-[11px] font-bold">
              <span className="relative flex size-2" aria-hidden>
                {st.live && (
                  <span
                    className={cn(
                      "absolute inline-flex size-full animate-ping rounded-full opacity-70",
                      st.dot,
                    )}
                  />
                )}
                <span className={cn("relative inline-flex size-2 rounded-full", st.dot)} />
              </span>
              {st.label}
            </span>
            <button
              type="button"
              onClick={() => void copy()}
              aria-label={
                copied ? t.codeCopied : format(t.copyRoomCode, { code: formatRoomCode(r.code) })
              }
              title={copied ? t.copiedBang : t.copyCode}
              className="absolute top-2.5 right-2.5 flex h-7 items-center gap-1.5 rounded-full border-2 border-dashed border-midnight/25 bg-paper px-2.5 font-mono text-[11.5px] font-bold tracking-wider transition-[transform,border-color] hover:border-midnight/50 active:scale-95"
            >
              {copied ? t.copiedBang : formatRoomCode(r.code)}
              {copied ? <Check size={12} aria-hidden /> : <Link2 size={12} aria-hidden />}
            </button>
          </div>

          <div className="flex flex-1 flex-col px-2.5 pt-3 pb-1">
            <Link
              href={href}
              className="block truncate text-[17px] font-extrabold tracking-tight hover:underline"
            >
              {r.name}
            </Link>
            <p className="truncate text-[12.5px] text-dim">
              {host
                ? format(t.hostedBy, {
                    mode: m_.modes[r.mode].title,
                    name: host.name.split(/\s+/)[0] ?? host.name,
                  })
                : m_.modes[r.mode].title}
            </p>
            {nudge && (
              <p
                className={cn(
                  "mt-1.5 flex min-w-0 items-center gap-1.5 text-[12px] font-semibold",
                  nudge.urgent ? "text-fg" : "text-dim",
                )}
                data-testid="room-card-nudge"
              >
                <Clock
                  size={13}
                  aria-hidden
                  className={cn("shrink-0", nudge.urgent && "text-tangerine")}
                />
                <span className="truncate">{nudge.text}</span>
                {actions.askClose && (
                  <button
                    type="button"
                    onClick={actions.askClose}
                    className="ml-auto shrink-0 rounded-full px-1.5 text-dim underline-offset-2 hover:text-fg hover:underline"
                  >
                    {m_.common.close}
                  </button>
                )}
              </p>
            )}

            <div className="mt-auto flex items-center justify-between gap-2 pt-4">
              <span className="flex min-w-0 items-center gap-2">
                <span
                  className="flex shrink-0 -space-x-2"
                  aria-label={plural(locale, m_.join.people, count)}
                >
                  {shown.map((p, i) => (
                    <span
                      key={p.userId}
                      title={p.name}
                      className={cn(
                        "size-8 items-center justify-center overflow-hidden rounded-full border-[3px] border-daylight text-[11px] font-bold text-white",
                        i === 3 ? "hidden @[20rem]:flex" : "flex",
                      )}
                      style={{ background: p.color }}
                    >
                      {p.image ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={p.image}
                          alt=""
                          className="size-full object-cover"
                          referrerPolicy="no-referrer"
                        />
                      ) : (
                        p.name.slice(0, 1).toUpperCase()
                      )}
                    </span>
                  ))}
                  {count > 3 && (
                    <span className="flex size-8 items-center justify-center rounded-full border-[3px] border-daylight bg-elev text-[11px] font-bold @[20rem]:hidden">
                      +{count - 3}
                    </span>
                  )}
                  {count > 4 && (
                    <span className="hidden size-8 items-center justify-center rounded-full border-[3px] border-daylight bg-elev text-[11px] font-bold @[20rem]:flex">
                      +{count - 4}
                    </span>
                  )}
                </span>
                <span
                  className="hidden truncate text-[12px] font-semibold whitespace-nowrap text-dim @[24rem]:inline"
                  aria-hidden
                >
                  {plural(locale, t.artists, count)}
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-1">
                <RoomMenuButton room={r} entries={actions.entries} />
                <Link
                  href={href}
                  className={cn(
                    "inline-flex h-10 shrink-0 items-center gap-1.5 rounded-full px-4 text-[13px] font-bold whitespace-nowrap transition-transform active:scale-95",
                    st.live ? "bg-midnight text-paper" : "bg-sunshine text-midnight",
                  )}
                >
                  {r.status === "lobby" ? t.open : t.rejoin}
                  <ArrowRight
                    size={15}
                    aria-hidden
                    className="transition-transform group-hover:translate-x-0.5"
                  />
                </Link>
              </span>
            </div>
          </div>
        </div>
      </RoomContextMenu>
      {actions.dialogs}
    </>
  );
}

/* --------------------------------------------------------------- create */

export function CreateRoomDialog({
  mode,
  onOpenChange,
}: {
  mode: RoomMode | null;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useMessages().together;
  return (
    <Dialog open={mode !== null} onOpenChange={onOpenChange}>
      <DialogContent title={t.startTitle} description={t.startText} className="sm:max-w-xl">
        {mode && <CreateRoomForm initial={mode} />}
      </DialogContent>
    </Dialog>
  );
}

function CreateRoomForm({ initial }: { initial: RoomMode }) {
  const ids = { name: useId(), err: useId() };
  const router = useRouter();
  const m_ = useMessages();
  const t = m_.together;
  const turnLabel = (seconds: number) => formatTurnFor(t, seconds);
  const [mode, setMode] = useState<RoomMode>(initial);
  const [name, setName] = useState("");
  // The mode's recommended size, until the person picks one themselves.
  const [picked, setPicked] = useState<RoomCanvasSizeId | null>(null);
  const size = picked ?? RECOMMENDED_SIZE[mode].id;
  const [bg, setBg] = useState<string>("#ffffff");
  // Index into ROUND_SECONDS_STEPS (default: 5 min).
  const [turn, setTurn] = useState<number>(ROUND_SECONDS_STEPS.indexOf(ROUND_SECONDS_DEFAULT));
  const [rounds, setRounds] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const s = roomCanvasSize(size);
    setBusy(true);
    setError(null);
    try {
      const room = await roomsApi.create({
        mode,
        ...(name.trim() ? { name: name.trim() } : {}),
        canvasWidth: s.w,
        canvasHeight: s.h,
        backgroundColor: bg,
        ...(mode === "relay" ? { roundSeconds: ROUND_SECONDS_STEPS[turn], rounds } : {}),
      });
      router.push(`/room/${room.code}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t.startFailed);
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-5" noValidate>
      <fieldset>
        <legend className="mb-2 text-[13px] font-semibold">{t.mode}</legend>
        <div className="grid grid-cols-3 gap-2" role="radiogroup">
          {ROOM_MODES.map((m) => (
            <button
              key={m}
              type="button"
              role="radio"
              aria-checked={mode === m}
              onClick={() => setMode(m)}
              className={cn(
                "flex flex-col items-center gap-1.5 rounded-[20px] border-2 bg-daylight p-1.5 pb-2 text-[13px] font-bold transition-colors",
                mode === m ? "border-midnight" : "border-transparent hover:bg-elev",
              )}
            >
              <span className={cn("flex w-full justify-center rounded-[14px] py-1", MODE_TINT[m])}>
                <ModeArt mode={m} className="max-w-[96px]" />
              </span>
              {m_.modes[m].title}
            </button>
          ))}
        </div>
        <p className="mt-2 text-[13px] text-dim">
          {m_.modes[mode].blurb}
          {isGameMode(mode) && ` ${format(t.minPlayers, { count: MIN_PLAYERS[mode] })}`}
        </p>
      </fieldset>

      <div>
        <Label htmlFor={ids.name}>{t.roomName}</Label>
        <Input
          id={ids.name}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={t.roomNamePlaceholder}
          maxLength={60}
        />
      </div>

      <fieldset>
        <legend className="mb-2 text-[13px] font-semibold">{t.canvas}</legend>
        <div className="flex flex-wrap gap-x-2 gap-y-3 pt-1">
          {ROOM_CANVAS_SIZES.map((s) => {
            const recommended = RECOMMENDED_SIZE[mode].id === s.id;
            return (
              <button
                key={s.id}
                type="button"
                aria-pressed={size === s.id}
                onClick={() => setPicked(s.id)}
                className={cn(
                  "relative h-10 rounded-full px-4 text-[13px] font-semibold",
                  size === s.id ? "bg-midnight text-paper" : "bg-daylight hover:bg-elev",
                )}
              >
                {t.sizes[s.id]}
                <span className="ml-1.5 font-normal tabular-nums opacity-70">
                  {s.w}×{s.h}
                </span>
                {recommended && (
                  <span className="absolute -top-2 -right-1 rounded-full bg-sunshine px-1.5 py-px text-[10px] font-bold text-midnight">
                    {t.best}
                  </span>
                )}
              </button>
            );
          })}
        </div>
        <p className="mt-2 text-[13px] text-dim" data-testid="size-hint">
          {size === RECOMMENDED_SIZE[mode].id
            ? format(t.recommended, {
                mode: m_.modes[mode].title.toLowerCase(),
                why: t.why[mode],
              })
            : format(t.worksBest, {
                mode: m_.modes[mode].title,
                size: t.sizes[RECOMMENDED_SIZE[mode].id].toLowerCase(),
                w: roomCanvasSize(RECOMMENDED_SIZE[mode].id).w,
                h: roomCanvasSize(RECOMMENDED_SIZE[mode].id).h,
              })}
        </p>
        <div className="mt-3 flex items-center gap-2" role="radiogroup" aria-label={t.background}>
          {BACKGROUND_SWATCHES.map((c) => (
            <button
              key={c}
              type="button"
              role="radio"
              aria-checked={bg === c}
              aria-label={format(t.backgroundColor, { color: c })}
              onClick={() => setBg(c)}
              className={cn(
                "size-8 rounded-full border border-midnight/15",
                bg === c && "outline-2 outline-offset-2 outline-midnight",
              )}
              style={{ background: c }}
            />
          ))}
        </div>
      </fieldset>

      {mode === "relay" && (
        <fieldset className={cardClasses({ tone: "daylight", radius: "panel", padding: "md" })}>
          <legend className="sr-only">{t.relaySettings}</legend>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span>
              <span className="block text-[14px] font-bold">{t.turnTime}</span>
              <span className="block text-[12px] text-dim">{t.turnTimeText}</span>
            </span>
            <Stepper
              label={t.turnTime}
              value={turn}
              min={0}
              max={ROUND_SECONDS_STEPS.length - 1}
              onChange={setTurn}
              format={(i) => turnLabel(ROUND_SECONDS_STEPS[i])}
            />
          </div>
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
            <span>
              <span className="block text-[14px] font-bold">{t.rounds}</span>
              <span className="block text-[12px] text-dim">{t.roundsText}</span>
            </span>
            <Stepper
              label={t.rounds}
              value={rounds}
              min={0}
              max={12}
              onChange={setRounds}
              format={(v) => (v === 0 ? t.everyone : String(v))}
            />
          </div>
        </fieldset>
      )}

      <FieldError id={ids.err}>{error}</FieldError>
      <div className="flex justify-end">
        <Button type="submit" size="lg" disabled={busy}>
          {busy ? <Spinner size={18} /> : null}
          {t.create}
        </Button>
      </div>
    </form>
  );
}

function Stepper({
  label,
  value,
  min,
  max,
  onChange,
  format: show,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (v: number) => void;
  format: (v: number) => string;
}) {
  const t = useMessages().together;
  return (
    <div
      className="flex items-center gap-1 rounded-full bg-paper p-1"
      role="group"
      aria-label={label}
    >
      <button
        type="button"
        aria-label={format(t.fewer, { label: label.toLowerCase() })}
        disabled={value <= min}
        onClick={() => onChange(Math.max(min, value - 1))}
        className={iconButtonClasses()}
      >
        <Minus size={16} />
      </button>
      <output
        aria-live="polite"
        className="min-w-[78px] text-center text-[14px] font-bold tabular-nums"
      >
        {show(value)}
      </output>
      <button
        type="button"
        aria-label={format(t.more, { label: label.toLowerCase() })}
        disabled={value >= max}
        onClick={() => onChange(Math.min(max, value + 1))}
        className={iconButtonClasses()}
      >
        <Plus size={16} />
      </button>
    </div>
  );
}

/** A turn length in the reader's language, like "5 min" or "1 min 30 s". */
function formatTurnFor(t: Messages["together"], seconds: number): string {
  const m = Math.floor(seconds / 60);
  const sec = seconds % 60;
  if (m === 0) return format(t.turn.seconds, { s: sec });
  return format(sec ? t.turn.both : t.turn.minutes, { m, s: sec });
}
