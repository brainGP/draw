"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useSyncExternalStore } from "react";
import { ArrowLeft, Check, Copy, Crown, Minus, Plus, Share2, X } from "lucide-react";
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
  formatTurn,
  type RoomMode,
} from "@/lib/rooms/constants";
import { cn } from "@/lib/utils";
import { DRAW_MODES } from "@/lib/games/labels";
import {
  battleVoteMs,
  GAME_SECONDS_DEFAULT,
  IMPOSTOR_ROUNDS_DEFAULT,
  IMPOSTOR_ROUNDS_MAX,
} from "@/lib/games/game";
import { RECOMMENDED_SIZE, ROOM_CANVAS_SIZES } from "@/lib/rooms/canvas-sizes";
import { ModeArt, MODE_COPY } from "./mode-art";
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
        text: `Draw with me on DrawTogether. Room code ${formatRoomCode(room.code)}`,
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
  const needs = n < MIN_PLAYERS[room.mode];
  const s = room.settings;
  const rounds = s.rounds === 0 ? n : s.rounds;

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
            className={cn(
              "relative overflow-hidden rounded-slab p-6 sm:p-8",
              MODE_COPY[room.mode].bg,
            )}
          >
            <p className="text-[13px] font-semibold">{MODE_COPY[room.mode].title}</p>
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
                      {room.mode === "relay" ? ` · starts on canvas ${i + 1}` : ""}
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
            {n === 1 && (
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
                    aria-checked={room.mode === m}
                    disabled={!isHost || busy !== null}
                    data-testid={`mode-${m}`}
                    onClick={() =>
                      room.mode !== m &&
                      void act({
                        action: "settings",
                        mode: m,
                        // Each game has its own sensible clock; drawing modes keep theirs.
                        ...(isGameMode(m)
                          ? { roundSeconds: GAME_SECONDS_DEFAULT[m], rounds: 0 }
                          : m === "relay" && isGameMode(room.mode)
                            ? { roundSeconds: ROUND_SECONDS_DEFAULT, rounds: 0 }
                            : {}),
                      })
                    }
                    className={cn(
                      "flex flex-col items-center gap-1.5 rounded-[20px] border-2 bg-daylight p-1.5 pb-2 text-center text-[13px] font-bold transition-[opacity,border-color,background-color]",
                      room.mode === m ? "border-midnight" : "border-transparent",
                      isHost && room.mode !== m && "hover:bg-elev",
                      !isHost && room.mode !== m && "opacity-45",
                    )}
                  >
                    <span
                      className={cn(
                        "flex w-full justify-center rounded-[14px] py-1",
                        MODE_COPY[m].bg,
                      )}
                    >
                      <ModeArt mode={m} className="max-w-[110px]" />
                    </span>
                    {MODE_COPY[m].title}
                  </button>
                ))}
              </div>
            </div>
          ))}
          <p className="mt-3 text-[14px]">{MODE_COPY[room.mode].blurb}</p>

          <div className="mt-4 rounded-[20px] bg-daylight p-3" data-testid="room-canvas-size">
            <p className="px-1 text-[14px] font-bold">Canvas</p>
            <div className="mt-2 flex flex-wrap gap-x-2 gap-y-3 pt-1">
              {ROOM_CANVAS_SIZES.map((c) => {
                const on = s.canvasWidth === c.w && s.canvasHeight === c.h;
                const best = RECOMMENDED_SIZE[room.mode].id === c.id;
                return (
                  <button
                    key={c.id}
                    type="button"
                    aria-pressed={on}
                    disabled={!isHost || busy !== null}
                    onClick={() =>
                      !on && void act({ action: "settings", canvasWidth: c.w, canvasHeight: c.h })
                    }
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

          {room.mode === "relay" && (
            <div className="mt-4 grid gap-2 sm:grid-cols-2">
              <Setting
                label="Time per turn"
                value={formatTurn(s.roundSeconds)}
                editable={isHost}
                disabled={busy !== null}
                onDec={() =>
                  void act({ action: "settings", roundSeconds: turnStep(s.roundSeconds, -1) })
                }
                onInc={() =>
                  void act({ action: "settings", roundSeconds: turnStep(s.roundSeconds, 1) })
                }
                canDec={s.roundSeconds > ROUND_SECONDS_MIN}
                canInc={s.roundSeconds < ROUND_SECONDS_MAX}
              />
              <Setting
                label="Rounds"
                value={s.rounds === 0 ? `Everyone (${n})` : String(s.rounds)}
                editable={isHost}
                disabled={busy !== null}
                onDec={() => void act({ action: "settings", rounds: Math.max(0, s.rounds - 1) })}
                onInc={() => void act({ action: "settings", rounds: s.rounds + 1 })}
                canDec={s.rounds > 0}
                canInc={s.rounds < 12}
              />
              <p className="text-[13px] text-dim sm:col-span-2">
                {n} {n === 1 ? "canvas" : "canvases"} · about{" "}
                {formatTurn(Math.round(rounds * s.roundSeconds))} in all. Each canvas stays with the
                person who started it.
              </p>
            </div>
          )}

          {room.mode === "battle" && (
            <div className="mt-4 grid gap-2 sm:grid-cols-2">
              <Setting
                label="Drawing time"
                value={formatTurn(s.roundSeconds)}
                editable={isHost}
                disabled={busy !== null}
                onDec={() =>
                  void act({ action: "settings", roundSeconds: turnStep(s.roundSeconds, -1) })
                }
                onInc={() =>
                  void act({ action: "settings", roundSeconds: turnStep(s.roundSeconds, 1) })
                }
                canDec={s.roundSeconds > ROUND_SECONDS_MIN}
                canInc={s.roundSeconds < ROUND_SECONDS_MAX}
              />
              <p className="self-center text-[13px] text-dim">
                Everyone gets the same theme. Then about{" "}
                {formatTurn(battleVoteMs(Math.max(2, n)) / 1000)} to rate each other&apos;s drawings
                with stars.
              </p>
            </div>
          )}

          {room.mode === "impostor" && (
            <div className="mt-4 grid gap-2 sm:grid-cols-2">
              <Setting
                label="Time per stroke"
                value={formatTurn(s.roundSeconds)}
                editable={isHost}
                disabled={busy !== null}
                onDec={() =>
                  void act({ action: "settings", roundSeconds: turnStep(s.roundSeconds, -1) })
                }
                onInc={() =>
                  void act({ action: "settings", roundSeconds: turnStep(s.roundSeconds, 1) })
                }
                canDec={s.roundSeconds > ROUND_SECONDS_MIN}
                canInc={s.roundSeconds < 120}
              />
              <Setting
                label="Strokes each"
                value={String(s.rounds === 0 ? IMPOSTOR_ROUNDS_DEFAULT : s.rounds)}
                editable={isHost}
                disabled={busy !== null}
                onDec={() =>
                  void act({
                    action: "settings",
                    rounds: Math.max(1, (s.rounds || IMPOSTOR_ROUNDS_DEFAULT) - 1),
                  })
                }
                onInc={() =>
                  void act({
                    action: "settings",
                    rounds: Math.min(
                      IMPOSTOR_ROUNDS_MAX,
                      (s.rounds || IMPOSTOR_ROUNDS_DEFAULT) + 1,
                    ),
                  })
                }
                canDec={(s.rounds || IMPOSTOR_ROUNDS_DEFAULT) > 1}
                canInc={(s.rounds || IMPOSTOR_ROUNDS_DEFAULT) < IMPOSTOR_ROUNDS_MAX}
              />
              <p className="text-[13px] text-dim sm:col-span-2">
                Everyone but one secret impostor sees the word. Take turns adding one stroke each,
                then vote on who was faking it.
              </p>
            </div>
          )}

          {room.mode === "telephone" && (
            <div className="mt-4 grid gap-2 sm:grid-cols-2">
              <Setting
                label="Drawing time"
                value={formatTurn(s.roundSeconds)}
                editable={isHost}
                disabled={busy !== null}
                onDec={() =>
                  void act({ action: "settings", roundSeconds: turnStep(s.roundSeconds, -1) })
                }
                onInc={() =>
                  void act({ action: "settings", roundSeconds: turnStep(s.roundSeconds, 1) })
                }
                canDec={s.roundSeconds > ROUND_SECONDS_MIN}
                canInc={s.roundSeconds < ROUND_SECONDS_MAX}
              />
              <Setting
                label="Steps"
                value={s.rounds === 0 ? `Everyone (${Math.max(n, 2)})` : String(s.rounds)}
                editable={isHost}
                disabled={busy !== null}
                onDec={() => void act({ action: "settings", rounds: Math.max(0, s.rounds - 1) })}
                onInc={() => void act({ action: "settings", rounds: s.rounds + 1 })}
                canDec={s.rounds > 0}
                canInc={s.rounds < 12}
              />
              <p className="text-[13px] text-dim sm:col-span-2">
                Write a sentence, draw a friend&apos;s sentence, guess another&apos;s drawing, and
                so on. At the end the host shows every chain, step by step.
              </p>
            </div>
          )}

          <div className="mt-6 flex flex-wrap items-center justify-end gap-3">
            {needs && (
              <p className="text-[14px] font-semibold text-dim">
                {MODE_LABEL[room.mode]} needs at least {MIN_PLAYERS[room.mode]} people.
              </p>
            )}
            {isHost ? (
              <Button
                size="lg"
                disabled={needs || busy !== null}
                onClick={() => void act({ action: "start" })}
                data-testid="start-room"
              >
                {busy === "start" && <Spinner size={18} />}
                {isGameMode(room.mode) ? "Start the game" : "Start drawing"}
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

function Setting({
  label,
  value,
  editable,
  disabled,
  onDec,
  onInc,
  canDec,
  canInc,
}: {
  label: string;
  value: string;
  editable: boolean;
  disabled: boolean;
  onDec: () => void;
  onInc: () => void;
  canDec: boolean;
  canInc: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-[20px] bg-daylight p-2 pl-4">
      <span className="text-[14px] font-bold">{label}</span>
      <span className="flex items-center gap-1 rounded-full bg-paper p-1">
        {editable && (
          <button
            type="button"
            aria-label={`Less: ${label}`}
            disabled={disabled || !canDec}
            onClick={onDec}
            className={iconButtonClasses()}
          >
            <Minus size={15} />
          </button>
        )}
        <output className="min-w-[96px] text-center text-[14px] font-bold tabular-nums">
          {value}
        </output>
        {editable && (
          <button
            type="button"
            aria-label={`More: ${label}`}
            disabled={disabled || !canInc}
            onClick={onInc}
            className={iconButtonClasses()}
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
