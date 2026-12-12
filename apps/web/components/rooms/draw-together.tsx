"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { ArrowRight, Loader2, Minus, Plus, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { FieldError, Input, Label } from "@/components/ui/field";
import { ApiError } from "@/lib/api/errors";
import { BACKGROUND_SWATCHES } from "@/lib/projects/constants";
import { formatRoomCode, normalizeRoomCode } from "@/lib/rooms/codes";
import {
  ROOM_MODES,
  ROUND_MINUTES_DEFAULT,
  ROUND_MINUTES_MAX,
  ROUND_MINUTES_MIN,
  type RoomMode,
} from "@/lib/rooms/constants";
import { roomsApi, useMyRooms } from "@/lib/rooms/client";
import type { RoomDTO } from "@/lib/rooms/schemas";
import { cn } from "@/lib/utils";
import { ModeArt, MODE_COPY } from "./mode-art";

export const ROOM_CANVAS_SIZES = [
  { id: "landscape", label: "Landscape", w: 1920, h: 1080 },
  { id: "square", label: "Square", w: 1600, h: 1600 },
  { id: "portrait", label: "Portrait", w: 1080, h: 1920 },
] as const;

/**
 * The lobby's "Draw together" section: start a room, join one with a code, and jump back
 * into rooms you're already in.
 */
export function DrawTogether() {
  const [open, setOpen] = useState<RoomMode | null>(null);
  return (
    <section
      aria-labelledby="together-h"
      className="mt-3 overflow-hidden rounded-[32px] bg-paper p-5 sm:p-7"
      data-testid="draw-together"
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="max-w-xl">
          <p className="inline-flex items-center gap-1.5 rounded-full bg-sunshine px-3 py-1 text-[13px] font-semibold">
            <Users size={14} aria-hidden /> With friends
          </p>
          <h2 id="together-h" className="mt-3 text-2xl font-extrabold tracking-tight sm:text-3xl">
            Draw together
          </h2>
          <p className="mt-1 text-[15px] text-dim">
            Start a room, share its code, and draw live with up to 8 people.
          </p>
        </div>
        <JoinByCode />
      </div>

      <div className="mt-5 grid gap-3 sm:grid-cols-3">
        {ROOM_MODES.map((m) => (
          <button
            key={m}
            type="button"
            onClick={() => setOpen(m)}
            className="group flex items-center gap-4 rounded-[28px] bg-daylight p-2.5 text-left transition-[transform,background-color] hover:bg-elev active:scale-[0.98] sm:flex-col sm:items-stretch sm:p-3"
            data-testid={`start-${m}`}
          >
            <span
              className={cn(
                "flex w-28 shrink-0 items-center justify-center rounded-[22px] px-2 py-1.5 sm:w-full sm:py-4",
                MODE_COPY[m].bg,
              )}
            >
              <ModeArt
                mode={m}
                className="transition-transform duration-300 group-hover:scale-[1.04] group-hover:-rotate-2 sm:max-w-[176px]"
              />
            </span>
            <span className="min-w-0 sm:px-2 sm:pb-2">
              <span className="flex items-center gap-1.5 text-[17px] font-bold">
                {MODE_COPY[m].title}
                <ArrowRight
                  size={16}
                  aria-hidden
                  className="text-dim transition-transform group-hover:translate-x-0.5 group-hover:text-fg"
                />
              </span>
              <span className="mt-0.5 block text-[13px] leading-snug text-dim">
                {MODE_COPY[m].blurb}
              </span>
            </span>
          </button>
        ))}
      </div>

      <MyRooms />
      <CreateRoomDialog mode={open} onOpenChange={(o) => !o && setOpen(null)} />
    </section>
  );
}

function JoinByCode() {
  const id = useId();
  const router = useRouter();
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const normal = normalizeRoomCode(code);
    if (!normal) {
      setError("Codes are 8 letters and numbers, like K7MQ-2XDP");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const room = await roomsApi.join(normal);
      router.push(`/room/${room.code}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't join. Try again.");
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit} className="w-full sm:w-auto" noValidate>
      <label htmlFor={id} className="mb-1.5 block px-1 text-[13px] font-semibold">
        Have a code?
      </label>
      <div className="flex gap-2">
        <input
          id={id}
          value={code}
          onChange={(e) => {
            setCode(e.target.value.toUpperCase());
            setError(null);
          }}
          placeholder="K7MQ-2XDP"
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          maxLength={60}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${id}-err` : undefined}
          className="h-11 w-full min-w-0 rounded-full bg-daylight px-5 font-mono text-[15px] tracking-[0.12em] uppercase placeholder:tracking-normal placeholder:text-dim focus:outline-2 focus:outline-midnight sm:w-44"
        />
        <Button type="submit" disabled={busy || code.trim() === ""}>
          {busy ? <Loader2 size={16} className="animate-spin" aria-hidden /> : null}
          Join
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

function roomStatusText(r: RoomDTO): string {
  if (r.status === "lobby") return `Waiting · ${r.participants.length} in`;
  if (r.status === "paused") return "Paused";
  if (r.mode === "relay") return `Round ${r.round + 1} of ${r.totalRounds}`;
  return "Drawing now";
}

function MyRooms() {
  const rooms = useMyRooms();
  const list = rooms.data ?? [];
  if (list.length === 0) return null;
  return (
    <div className="mt-5" data-testid="my-rooms">
      <h3 className="mb-2 px-1 text-[13px] font-semibold text-dim">Your rooms</h3>
      <ul className="flex gap-2 overflow-x-auto pb-1">
        {list.map((r) => (
          <li key={r.id} className="shrink-0">
            <Link
              href={`/room/${r.code}`}
              className="flex items-center gap-3 rounded-full bg-daylight py-1.5 pr-4 pl-1.5 hover:bg-elev"
            >
              <span className={cn("size-9 shrink-0 rounded-full p-1", MODE_COPY[r.mode].bg)}>
                <ModeArt mode={r.mode} />
              </span>
              <span className="min-w-0">
                <span className="block max-w-[180px] truncate text-[14px] font-bold">{r.name}</span>
                <span className="block text-[12px] text-dim">
                  {roomStatusText(r)} · {formatRoomCode(r.code)}
                </span>
              </span>
              {r.status !== "lobby" && (
                <span className="relative flex size-2" aria-hidden>
                  <span className="absolute inline-flex size-full animate-ping rounded-full bg-success opacity-60" />
                  <span className="relative inline-flex size-2 rounded-full bg-success" />
                </span>
              )}
            </Link>
          </li>
        ))}
      </ul>
    </div>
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
  return (
    <Dialog open={mode !== null} onOpenChange={onOpenChange}>
      <DialogContent
        title="Start a room"
        description="Pick how you'll draw. You'll get a code to share."
        className="sm:max-w-xl"
      >
        {mode && <CreateRoomForm initial={mode} />}
      </DialogContent>
    </Dialog>
  );
}

function CreateRoomForm({ initial }: { initial: RoomMode }) {
  const ids = { name: useId(), err: useId() };
  const router = useRouter();
  const [mode, setMode] = useState<RoomMode>(initial);
  const [name, setName] = useState("");
  const [size, setSize] = useState<(typeof ROOM_CANVAS_SIZES)[number]["id"]>("landscape");
  const [bg, setBg] = useState<string>("#ffffff");
  const [minutes, setMinutes] = useState(ROUND_MINUTES_DEFAULT);
  const [rounds, setRounds] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const s = ROOM_CANVAS_SIZES.find((x) => x.id === size)!;
    setBusy(true);
    setError(null);
    try {
      const room = await roomsApi.create({
        mode,
        ...(name.trim() ? { name: name.trim() } : {}),
        canvasWidth: s.w,
        canvasHeight: s.h,
        backgroundColor: bg,
        ...(mode === "relay" ? { roundMinutes: minutes, rounds } : {}),
      });
      router.push(`/room/${room.code}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't start a room. Try again.");
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-5" noValidate>
      <fieldset>
        <legend className="mb-2 text-[13px] font-semibold">Mode</legend>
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
              <span
                className={cn("flex w-full justify-center rounded-[14px] py-1", MODE_COPY[m].bg)}
              >
                <ModeArt mode={m} className="max-w-[96px]" />
              </span>
              {MODE_COPY[m].title}
            </button>
          ))}
        </div>
        <p className="mt-2 text-[13px] text-dim">{MODE_COPY[mode].blurb}</p>
      </fieldset>

      <div>
        <Label htmlFor={ids.name}>Room name</Label>
        <Input
          id={ids.name}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Optional, e.g. Friday doodles"
          maxLength={60}
        />
      </div>

      <fieldset>
        <legend className="mb-2 text-[13px] font-semibold">Canvas</legend>
        <div className="flex flex-wrap gap-2">
          {ROOM_CANVAS_SIZES.map((s) => (
            <button
              key={s.id}
              type="button"
              aria-pressed={size === s.id}
              onClick={() => setSize(s.id)}
              className={cn(
                "h-10 rounded-full px-4 text-[13px] font-semibold",
                size === s.id ? "bg-midnight text-paper" : "bg-daylight hover:bg-elev",
              )}
            >
              {s.label}
              <span className="ml-1.5 font-normal tabular-nums opacity-70">
                {s.w}×{s.h}
              </span>
            </button>
          ))}
        </div>
        <div className="mt-3 flex items-center gap-2" role="radiogroup" aria-label="Background">
          {BACKGROUND_SWATCHES.map((c) => (
            <button
              key={c}
              type="button"
              role="radio"
              aria-checked={bg === c}
              aria-label={`Background ${c}`}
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
        <fieldset className="rounded-[24px] bg-daylight p-4">
          <legend className="sr-only">Relay settings</legend>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span>
              <span className="block text-[14px] font-bold">Minutes per turn</span>
              <span className="block text-[12px] text-dim">
                Then everyone moves to the next canvas
              </span>
            </span>
            <Stepper
              label="Minutes per turn"
              value={minutes}
              min={ROUND_MINUTES_MIN}
              max={ROUND_MINUTES_MAX}
              onChange={setMinutes}
              format={(v) => `${v} min`}
            />
          </div>
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
            <span>
              <span className="block text-[14px] font-bold">Rounds</span>
              <span className="block text-[12px] text-dim">
                “Everyone” = each person draws on every canvas once
              </span>
            </span>
            <Stepper
              label="Rounds"
              value={rounds}
              min={0}
              max={12}
              onChange={setRounds}
              format={(v) => (v === 0 ? "Everyone" : String(v))}
            />
          </div>
        </fieldset>
      )}

      <FieldError id={ids.err}>{error}</FieldError>
      <div className="flex justify-end">
        <Button type="submit" size="lg" disabled={busy}>
          {busy ? <Loader2 size={18} className="animate-spin" aria-hidden /> : null}
          Create room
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
  format,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (v: number) => void;
  format: (v: number) => string;
}) {
  return (
    <div
      className="flex items-center gap-1 rounded-full bg-paper p-1"
      role="group"
      aria-label={label}
    >
      <button
        type="button"
        aria-label={`Fewer ${label.toLowerCase()}`}
        disabled={value <= min}
        onClick={() => onChange(Math.max(min, value - 1))}
        className="flex size-9 items-center justify-center rounded-full hover:bg-daylight disabled:opacity-40"
      >
        <Minus size={16} />
      </button>
      <output
        aria-live="polite"
        className="min-w-[78px] text-center text-[14px] font-bold tabular-nums"
      >
        {format(value)}
      </output>
      <button
        type="button"
        aria-label={`More ${label.toLowerCase()}`}
        disabled={value >= max}
        onClick={() => onChange(Math.min(max, value + 1))}
        className="flex size-9 items-center justify-center rounded-full hover:bg-daylight disabled:opacity-40"
      >
        <Plus size={16} />
      </button>
    </div>
  );
}
