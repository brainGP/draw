"use client";

import Link from "@/components/i18n/link";
import { useRouter } from "@/lib/i18n/navigation";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ArrowLeft, Check, Copy, Crown, Lock, Minus, Plus, Share2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/components/ui/toast";
import { ApiError } from "@/lib/api/errors";
import { formatRoomCode } from "@/lib/rooms/codes";
import type { RoomConnection, RoomSnapshot } from "@/lib/rooms/connection";
import {
  GAME_MODES,
  isGameMode,
  MIN_PLAYERS,
  MODE_LABEL,
  ROOM_MAX_PARTICIPANTS,
  ROUND_SECONDS_DEFAULT,
  ROUND_SECONDS_MAX,
  ROUND_SECONDS_MIN,
  ROUND_SECONDS_STEPS,
  RELAY_LAPS_MAX,
  formatTurn,
  type RoomMode,
} from "@/lib/rooms/constants";
import { cn } from "@/lib/utils";
import { parseDuration } from "@/lib/rooms/duration";
import { relayLaps, resolveRounds } from "@/lib/rooms/schedule";
import { DRAW_MODES } from "@/lib/games/labels";
import { WORD_CATEGORY_NAMES, WORD_CATEGORIES } from "@/lib/games/words";
import {
  battleVoteMs,
  GAME_SECONDS_DEFAULT,
  IMPOSTOR_STROKES_DEFAULT,
  IMPOSTOR_STROKES_MAX,
} from "@/lib/games/game";
import { RECOMMENDED_SIZE, ROOM_CANVAS_SIZES } from "@/lib/rooms/canvas-sizes";
import { ModeArt, MODE_TINT } from "./mode-art";
import { useMessages } from "@/lib/i18n/client";
import { AskingList, PasscodeControl } from "./passcode";
import type { Me } from "./room-view";
import { iconButtonClasses } from "@/components/ui/icon-button";
import { Spinner } from "@/components/ui/spinner";
import { headingClasses } from "@/components/ui/typography";
import { cardClasses } from "@/components/ui/card";

/**
 * Before the start: the code to share, who's here (live), the mode and its settings (the
 * host changes them; everyone sees them update), and Start.
 */
export function WaitingRoom({
  conn,
  snap,
  me,
}: {
  conn: RoomConnection;
  snap: RoomSnapshot;
  me: Me;
}) {
  const { room, online } = snap;
  const router = useRouter();
  const modeCopy = useMessages().modes;
  const toast = useToast();
  const isHost = room.hostId === me.id;
  const [busy, setBusy] = useState<string | null>(null);
  const [copied, setCopied] = useState<"code" | "link" | null>(null);
  const link = typeof window === "undefined" ? "" : `${window.location.origin}/room/${room.code}`;

  const act = async (body: { action: string; [k: string]: unknown }) => {
    setBusy(body.action);
    try {
      await conn.act(body);
      return true;
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : "That didn't work. Try again.");
      return false;
    } finally {
      setBusy(null);
    }
  };
  const copy = async (what: "code" | "link") => {
    try {
      await navigator.clipboard.writeText(what === "code" ? formatRoomCode(room.code) : link);
      setCopied(what);
      setTimeout(() => setCopied(null), 1500);
    } catch {
      toast.error("Couldn't copy. Select the code and copy it yourself.");
    }
  };
  const share = async () => {
    try {
      await navigator.share({
        title: room.name,
        text: `Draw with me on CanvasTogether. Room code ${formatRoomCode(room.code)}`,
        url: link,
      });
    } catch {
      /* cancelled */
    }
  };
  const canShare = useSyncExternalStore(
    noSubscribe,
    () => typeof navigator.share === "function",
    () => false,
  );
  const n = room.participants.length;

  // The mode, canvas size, time, rounds and word categories change on screen the moment you tap or type; they're
  // saved together a moment later (one request for several taps, one at a time, so replies
  // never arrive out of order). Start waits until they're saved.
  const [draft, setDraft] = useState<Draft>({});
  const [saving, setSaving] = useState(false);
  const dirty = Object.keys(clean(draft)).length > 0;
  const latest = useRef(draft);
  useEffect(() => {
    latest.current = draft;
  }, [draft]);
  useEffect(() => {
    if (!dirty || saving) return;
    const t = setTimeout(async () => {
      const sent = latest.current;
      setSaving(true);
      try {
        await conn.act({ action: "settings", ...clean(sent) });
        // Keep only what changed again while this was on its way.
        setDraft(
          (d) =>
            Object.fromEntries(
              Object.entries(clean(d)).filter(([k, v]) => sent[k as keyof Draft] !== v),
            ) as Draft,
        );
      } catch (err) {
        toast.error(err instanceof ApiError ? err.message : "Couldn't save that. Try again.");
        setDraft({});
      } finally {
        setSaving(false);
      }
    }, 250);
    return () => clearTimeout(t);
  }, [draft, dirty, saving, conn, toast]);
  const change = (patch: Draft) => setDraft((d) => ({ ...d, ...patch }));
  const pending = dirty || saving;
  const { mode: draftMode, ...draftSettings } = clean(draft);
  const s = { ...room.settings, ...draftSettings };
  // The mode on screen: the one just tapped, while it's being saved.
  const mode: RoomMode = draftMode ?? room.mode;
  const needs = n < MIN_PLAYERS[mode];
  // Relay: rounds are laps (every canvas goes round everyone once); turns = laps × people.
  const laps = relayLaps(s.rounds);
  const turns = resolveRounds(s.rounds, n);

  return (
    <main className="min-h-dvh bg-daylight px-3 py-4 sm:px-6 sm:py-6" data-testid="waiting-room">
      <div className="mx-auto max-w-5xl">
        <div className="flex items-center justify-between gap-2">
          <Link
            href="/canvas"
            className="inline-flex items-center gap-1.5 rounded-full bg-paper px-4 py-2 text-[14px] font-semibold"
          >
            <ArrowLeft size={16} aria-hidden /> Your canvases
          </Link>
          <Button
            variant="ghost"
            size="sm"
            disabled={busy !== null}
            onClick={async () => {
              if (await act({ action: "leave" })) router.push("/canvas");
            }}
          >
            {isHost ? "Close room" : "Leave"}
          </Button>
        </div>

        <div className="mt-4 grid gap-3 lg:grid-cols-[1.1fr_1fr]">
          {/* Invite */}
          <section
            aria-labelledby="invite-h"
            className={cn("relative overflow-hidden rounded-slab p-6 sm:p-8", MODE_TINT[mode])}
          >
            <p className="text-[13px] font-semibold">{modeCopy[mode].title}</p>
            <h1 id="invite-h" className={headingClasses("page", "mt-1")}>
              {room.name}
            </h1>
            <p className="mt-6 text-[13px] font-semibold">Room code</p>
            <p
              className="mt-1 font-mono text-[clamp(2.25rem,8vw,4rem)] leading-none font-extrabold tracking-[0.08em] select-all"
              data-testid="waiting-code"
            >
              {formatRoomCode(room.code)}
            </p>
            <div className="mt-5 flex flex-wrap gap-2">
              <Button variant="primary" onClick={() => copy("link")}>
                {copied === "link" ? (
                  <Check size={16} aria-hidden />
                ) : (
                  <Copy size={16} aria-hidden />
                )}
                {copied === "link" ? "Link copied" : "Copy invite link"}
              </Button>
              <Button variant="secondary" className="bg-paper" onClick={() => copy("code")}>
                {copied === "code" ? "Copied" : "Copy code"}
              </Button>
              {canShare && (
                <Button variant="secondary" className="bg-paper" onClick={share}>
                  <Share2 size={16} aria-hidden /> Share
                </Button>
              )}
            </div>
            <p className="mt-4 text-[13px] font-medium">
              Friends sign in with Google, then enter the code on their Canvases page or open the
              link.
            </p>
            <p className="mt-1.5 text-[12.5px] text-dim" data-testid="waiting-closes">
              The room closes, and its code stops working, after a day with nothing happening.
            </p>
            {isHost ? (
              <div className="mt-5 rounded-[24px] bg-paper/70 p-3">
                <PasscodeControl conn={conn} room={room} />
              </div>
            ) : (
              room.locked && (
                <p className="mt-4 flex items-center gap-2 text-[13px] font-semibold">
                  <Lock size={14} aria-hidden /> This room has a passcode.
                </p>
              )
            )}
          </section>

          {/* People */}
          <section aria-labelledby="people-h" className={cardClasses()}>
            <div className="flex items-baseline justify-between">
              <h2 id="people-h" className={headingClasses("section")}>
                Who&apos;s here
              </h2>
              <span className="text-[13px] font-semibold text-dim tabular-nums">
                {n} / {ROOM_MAX_PARTICIPANTS}
              </span>
            </div>
            <ul className="mt-4 space-y-2" data-testid="participants">
              {room.participants.map((p, i) => (
                <li
                  key={p.userId}
                  className="flex animate-[toast-in_160ms_ease-out] items-center gap-3 rounded-[20px] bg-daylight p-2 pr-3"
                >
                  <span className="relative">
                    <span
                      className="flex size-10 items-center justify-center rounded-full text-[15px] font-bold text-midnight"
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
                    <span
                      className={cn(
                        "absolute -right-0.5 -bottom-0.5 size-3.5 rounded-full border-2 border-daylight",
                        online.has(p.userId) ? "bg-success" : "bg-midnight/25",
                      )}
                      aria-hidden
                    />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5 text-[15px] font-bold">
                      <span className="truncate">{p.name}</span>
                      {p.userId === me.id && <span className="text-dim">(you)</span>}
                      {p.userId === room.hostId && (
                        <Crown size={14} className="shrink-0 text-tangerine" aria-label="Host" />
                      )}
                    </span>
                    <span className="block text-[12px] text-dim">
                      {online.has(p.userId) ? "Here" : "Away"}
                      {mode === "relay" ? ` · starts on canvas ${i + 1}` : ""}
                    </span>
                  </span>
                  {isHost && p.userId !== me.id && (
                    <button
                      type="button"
                      aria-label={`Remove ${p.name}`}
                      onClick={() => void act({ action: "remove", userId: p.userId })}
                      className={iconButtonClasses({
                        variant: "muted",
                        className: "hover:bg-paper",
                      })}
                    >
                      <X size={16} />
                    </button>
                  )}
                </li>
              ))}
            </ul>
            {isHost && room.requests.length > 0 && (
              <div className="mt-4 rounded-[24px] bg-daylight p-3">
                <AskingList conn={conn} room={room} />
              </div>
            )}
            {n === 1 && room.requests.length === 0 && (
              <p className="mt-4 rounded-[20px] border-2 border-dashed border-midnight/15 p-4 text-center text-[14px] text-dim">
                Waiting for friends… share the code to invite them.
              </p>
            )}
          </section>
        </div>

        {/* Mode and settings */}
        <section aria-labelledby="settings-h" className={cardClasses({ className: "mt-3" })}>
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <h2 id="settings-h" className={headingClasses("section")}>
                How you&apos;ll draw
              </h2>
              <p className="mt-1 text-[14px] text-dim">
                {isHost
                  ? "You're the host: change anything until you start."
                  : "The host sets this up."}
              </p>
            </div>
          </div>
          {(
            [
              ["Draw together", DRAW_MODES],
              ["Party games", GAME_MODES],
            ] as const
          ).map(([group, modes]) => (
            <div key={group} className="mt-4">
              <p className="px-1 pb-2 text-[13px] font-bold text-dim">{group}</p>
              <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label={group}>
                {modes.map((m: RoomMode) => (
                  <button
                    key={m}
                    type="button"
                    role="radio"
                    aria-checked={mode === m}
                    disabled={!isHost}
                    data-testid={`mode-${m}`}
                    onClick={() => {
                      if (mode === m) return;
                      // Shown at once and saved a moment later. The new mode brings its own
                      // times (each game has its sensible clock; drawing modes keep theirs);
                      // unsaved edits to the old ones go.
                      setDraft((d) => ({
                        mode: m,
                        categories: d.categories,
                        canvasWidth: d.canvasWidth,
                        canvasHeight: d.canvasHeight,
                        ...(isGameMode(m)
                          ? { roundSeconds: GAME_SECONDS_DEFAULT[m], rounds: 0 }
                          : m === "relay" && isGameMode(room.mode)
                            ? { roundSeconds: ROUND_SECONDS_DEFAULT, rounds: 0 }
                            : {}),
                      }));
                    }}
                    className={cn(
                      "flex flex-col items-center gap-1.5 rounded-[20px] border-2 bg-daylight p-1.5 pb-2 text-center text-[13px] font-bold transition-[opacity,border-color,background-color]",
                      mode === m ? "border-midnight" : "border-transparent",
                      isHost && mode !== m && "hover:bg-elev",
                      !isHost && mode !== m && "opacity-45",
                    )}
                  >
                    <span
                      className={cn("flex w-full justify-center rounded-[14px] py-1", MODE_TINT[m])}
                    >
                      <ModeArt mode={m} className="max-w-[110px]" />
                    </span>
                    {modeCopy[m].title}
                  </button>
                ))}
              </div>
            </div>
          ))}
          <p className="mt-3 text-[14px]">{modeCopy[mode].blurb}</p>

          <div className="mt-4 rounded-[20px] bg-daylight p-3" data-testid="room-canvas-size">
            <p className="px-1 text-[14px] font-bold">Canvas</p>
            <div className="mt-2 flex flex-wrap gap-x-2 gap-y-3 pt-1">
              {ROOM_CANVAS_SIZES.map((c) => {
                const on = s.canvasWidth === c.w && s.canvasHeight === c.h;
                const best = RECOMMENDED_SIZE[mode].id === c.id;
                return (
                  <button
                    key={c.id}
                    type="button"
                    aria-pressed={on}
                    disabled={!isHost}
                    onClick={() => !on && change({ canvasWidth: c.w, canvasHeight: c.h })}
                    className={cn(
                      "relative h-9 rounded-full px-3.5 text-[13px] font-semibold",
                      on ? "bg-midnight text-paper" : "bg-paper enabled:hover:bg-elev",
                      !isHost && !on && "opacity-45",
                    )}
                  >
                    {c.label}
                    <span className="ml-1.5 font-normal tabular-nums opacity-70">
                      {c.w}×{c.h}
                    </span>
                    {best && (
                      <span className="absolute -top-2 -right-1 rounded-full bg-sunshine px-1.5 py-px text-[10px] font-bold text-midnight">
                        Best
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
            {!ROOM_CANVAS_SIZES.some((c) => c.w === s.canvasWidth && c.h === s.canvasHeight) && (
              <p className="mt-2 px-1 text-[13px] text-dim tabular-nums">
                {s.canvasWidth}×{s.canvasHeight} px
              </p>
            )}
          </div>

          {mode === "relay" && (
            <div className="mt-4 grid gap-2 sm:grid-cols-2">
              <Setting
                label="Time per turn"
                kind="time"
                value={s.roundSeconds}
                min={ROUND_SECONDS_MIN}
                max={ROUND_SECONDS_MAX}
                editable={isHost}
                onChange={(v) => change({ roundSeconds: v })}
              />
              <Setting
                label="Rounds"
                kind="count"
                value={laps}
                min={1}
                max={RELAY_LAPS_MAX}
                editable={isHost}
                onChange={(v) => change({ rounds: v })}
              />
              <p className="text-[13px] text-dim sm:col-span-2" data-testid="relay-plan">
                In a round, you start on your own canvas, then it goes to{" "}
                {n === 2 ? "your friend" : "each friend"} in turn: {turns}{" "}
                {turns === 1 ? "turn" : "turns"}, about{" "}
                {formatTurn(Math.round(turns * s.roundSeconds))} in all. Each canvas stays with the
                person who started it.
              </p>
            </div>
          )}

          {mode === "battle" && (
            <div className="mt-4 grid gap-2 sm:grid-cols-2">
              <Setting
                label="Drawing time"
                kind="time"
                value={s.roundSeconds}
                min={ROUND_SECONDS_MIN}
                max={ROUND_SECONDS_MAX}
                editable={isHost}
                onChange={(v) => change({ roundSeconds: v })}
              />
              <p className="self-center text-[13px] text-dim">
                Everyone gets the same theme. Then about{" "}
                {formatTurn(battleVoteMs(Math.max(2, n)) / 1000)} to rate each other&apos;s drawings
                with stars.
              </p>
            </div>
          )}

          {mode === "impostor" && (
            <div className="mt-4 grid gap-2 sm:grid-cols-2">
              <Setting
                label="Time per turn"
                kind="time"
                value={s.roundSeconds}
                min={ROUND_SECONDS_MIN}
                max={120}
                editable={isHost}
                onChange={(v) => change({ roundSeconds: v })}
              />
              <Setting
                label="Strokes per turn"
                kind="count"
                value={s.rounds || IMPOSTOR_STROKES_DEFAULT}
                min={1}
                max={IMPOSTOR_STROKES_MAX}
                editable={isHost}
                onChange={(v) => change({ rounds: v })}
              />
              <p className="text-[13px] text-dim sm:col-span-2">
                Everyone but one secret impostor sees the word. Take turns adding{" "}
                {s.rounds || IMPOSTOR_STROKES_DEFAULT} strokes each, then vote on who was faking it.
              </p>
            </div>
          )}

          {mode === "telephone" && (
            <div className="mt-4 grid gap-2 sm:grid-cols-2">
              <Setting
                label="Drawing time"
                kind="time"
                value={s.roundSeconds}
                min={ROUND_SECONDS_MIN}
                max={ROUND_SECONDS_MAX}
                editable={isHost}
                onChange={(v) => change({ roundSeconds: v })}
              />
              <Setting
                label="Steps"
                kind="count"
                value={s.rounds}
                min={0}
                max={Math.max(n, 2)}
                zeroLabel={`Everyone (${Math.max(n, 2)})`}
                editable={isHost}
                onChange={(v) => change({ rounds: v })}
              />
              <p className="text-[13px] text-dim sm:col-span-2">
                Write a sentence, draw a friend&apos;s sentence, guess another&apos;s drawing, and
                so on. At the end the host shows every chain, step by step.
              </p>
            </div>
          )}

          {isGameMode(mode) && (
            <WordCategories
              chosen={draft.categories ?? room.settings.categories}
              editable={isHost}
              onChange={(categories) => change({ categories })}
            />
          )}

          <div className="mt-6 flex flex-wrap items-center justify-end gap-3">
            {needs && (
              <p className="text-[14px] font-semibold text-dim">
                {MODE_LABEL[mode]} needs at least {MIN_PLAYERS[mode]} people.
              </p>
            )}
            {isHost ? (
              <Button
                size="lg"
                disabled={needs || busy !== null || pending}
                onClick={() => void act({ action: "start" })}
                data-testid="start-room"
              >
                {(busy === "start" || pending) && <Spinner size={18} />}
                {pending ? "Saving…" : isGameMode(mode) ? "Start the game" : "Start drawing"}
              </Button>
            ) : (
              <p className="flex items-center gap-2 rounded-full bg-daylight px-5 py-3 text-[14px] font-semibold">
                <Spinner size={16} /> Waiting for the host to start
              </p>
            )}
          </div>
        </section>
      </div>
    </main>
  );
}

const noSubscribe = () => () => {};

type Draft = {
  mode?: RoomMode;
  roundSeconds?: number;
  rounds?: number;
  categories?: string[];
  canvasWidth?: number;
  canvasHeight?: number;
};

/** A draft without its unset fields (so spreading it over the settings keeps theirs). */
/** The draft without unset keys. */
function clean(d: Draft): Draft {
  return Object.fromEntries(Object.entries(d).filter(([, v]) => v !== undefined)) as Draft;
}

/** "2:30", as typed into a time box. */
function clock(seconds: number) {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/**
 * One setting: minus, the value (a box you can type into), plus. Taps change it on screen at
 * once; the room saves it a moment later. Typed values are kept within min and max.
 */
/**
 * Which words the game picks from: every category (the default) or the ones the host taps.
 * Shown at once and saved with the other settings; everyone sees the choice.
 */
function WordCategories({
  chosen,
  editable,
  onChange,
}: {
  chosen: readonly string[];
  editable: boolean;
  onChange: (next: string[]) => void;
}) {
  const on = chosen;
  const all = on.length === 0;
  const set = (next: string[]) => onChange(next.length === WORD_CATEGORY_NAMES.length ? [] : next);
  const words = (all ? WORD_CATEGORY_NAMES : on).reduce(
    (n, c) => n + (WORD_CATEGORIES[c as keyof typeof WORD_CATEGORIES]?.length ?? 0),
    0,
  );
  const chip = (active: boolean) =>
    cn(
      "h-9 rounded-full px-3.5 text-[13px] font-bold transition-[background-color,color,transform] duration-150 active:scale-95 disabled:active:scale-100",
      active ? "bg-midnight text-sunshine" : "bg-daylight text-midnight hover:bg-elev",
    );
  return (
    <div className="mt-5" data-testid="word-categories">
      <div className="flex items-baseline justify-between gap-2 px-1 pb-2">
        <p className="text-[13px] font-bold text-dim">Words from</p>
        <p className="text-[12px] font-semibold text-dim tabular-nums">{words} words</p>
      </div>
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Word categories">
        <button
          type="button"
          aria-pressed={all}
          disabled={!editable}
          onClick={() => set([])}
          className={chip(all)}
        >
          Everything
        </button>
        {WORD_CATEGORY_NAMES.map((c) => {
          const active = !all && on.includes(c);
          return (
            <button
              key={c}
              type="button"
              aria-pressed={active}
              disabled={!editable}
              onClick={() => set(active ? on.filter((x) => x !== c) : [...(all ? [] : on), c])}
              className={chip(active)}
            >
              {c}
            </button>
          );
        })}
      </div>
      <p className="mt-2 px-1 text-[12px] text-dim">
        Draw Battle themes are random sentences built from these words.
      </p>
    </div>
  );
}

function Setting({
  label,
  kind,
  value,
  min,
  max,
  zeroLabel,
  editable,
  onChange,
}: {
  label: string;
  kind: "time" | "count";
  value: number;
  min: number;
  max: number;
  /** What 0 means, for counts where it's "the default" (shown instead of 0). */
  zeroLabel?: string;
  editable: boolean;
  onChange: (v: number) => void;
}) {
  const shown =
    kind === "time" ? formatTurn(value) : value === 0 && zeroLabel ? zeroLabel : String(value);
  // While typing: the text as typed; otherwise the value.
  const [text, setText] = useState<string | null>(null);
  const clamp = (v: number) => Math.min(max, Math.max(min, v));
  const commit = () => {
    if (text === null) return;
    const raw = text.trim();
    const v =
      kind === "time"
        ? parseDuration(raw)
        : raw === "" && zeroLabel
          ? 0
          : /^\d+$/.test(raw)
            ? Number(raw)
            : null;
    if (v !== null && clamp(v) !== value) onChange(clamp(v));
    setText(null);
  };
  const step = (dir: 1 | -1) => {
    setText(null);
    onChange(kind === "time" ? clamp(turnStep(value, dir)) : clamp(value + dir));
  };
  const range =
    kind === "time"
      ? `${formatTurn(min)} to ${formatTurn(max)}. Type minutes, like 2 or 1:30.`
      : `${zeroLabel ? "Empty for everyone, or " : ""}${min || 1} to ${max}.`;
  return (
    <div className="flex items-center justify-between gap-3 rounded-[20px] bg-daylight p-2 pl-4">
      <span className="text-[14px] font-bold">{label}</span>
      <span className="flex items-center gap-1 rounded-full bg-paper p-1">
        {editable && (
          <button
            type="button"
            aria-label={`Less: ${label}`}
            disabled={value <= min}
            onClick={() => step(-1)}
            className={cn(iconButtonClasses(), "active:scale-90")}
          >
            <Minus size={15} />
          </button>
        )}
        {editable ? (
          <input
            aria-label={label}
            title={range}
            inputMode={kind === "time" ? "decimal" : "numeric"}
            value={text ?? shown}
            onFocus={(e) => {
              setText(
                kind === "time" ? clock(value) : value === 0 && zeroLabel ? "" : String(value),
              );
              const el = e.currentTarget;
              // Select it all to type over (only if still focused: select() would focus it again).
              requestAnimationFrame(() => {
                if (document.activeElement === el) el.select();
              });
            }}
            onChange={(e) => setText(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === "Enter") e.currentTarget.blur();
              if (e.key === "Escape") {
                setText(null);
                e.currentTarget.blur();
              }
              if (e.key === "ArrowUp" || e.key === "ArrowDown") {
                e.preventDefault();
                step(e.key === "ArrowUp" ? 1 : -1);
              }
            }}
            placeholder={zeroLabel}
            className="h-9 w-[110px] rounded-full bg-transparent text-center text-[14px] font-bold tabular-nums transition-colors hover:bg-daylight focus:bg-daylight focus:outline-2 focus:outline-midnight"
          />
        ) : (
          <output className="min-w-[96px] text-center text-[14px] font-bold tabular-nums">
            {shown}
          </output>
        )}
        {editable && (
          <button
            type="button"
            aria-label={`More: ${label}`}
            disabled={value >= max}
            onClick={() => step(1)}
            className={cn(iconButtonClasses(), "active:scale-90")}
          >
            <Plus size={15} />
          </button>
        )}
      </span>
    </div>
  );
}

/** The next turn length up or down the stepper's list (any stored value snaps onto it). */
function turnStep(current: number, dir: 1 | -1): number {
  const steps = ROUND_SECONDS_STEPS as readonly number[];
  if (dir > 0) return steps.find((v) => v > current) ?? steps[steps.length - 1];
  return [...steps].reverse().find((v) => v < current) ?? steps[0];
}
