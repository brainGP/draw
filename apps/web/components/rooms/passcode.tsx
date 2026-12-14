"use client";

import { useRef, useState } from "react";
import { Popover, Switch } from "radix-ui";
import { Lock, LockOpen, RefreshCw } from "lucide-react";
import { useToast } from "@/components/ui/toast";
import { Spinner } from "@/components/ui/spinner";
import { ApiError } from "@/lib/api/errors";
import type { RoomConnection } from "@/lib/rooms/connection";
import type { RoomDTO } from "@/lib/rooms/schemas";
import { cn } from "@/lib/utils";

/** Four random digits (never "0000"-style repeats of one digit). */
function randomPasscode(): string {
  const n = new Uint16Array(4);
  for (;;) {
    crypto.getRandomValues(n);
    const code = Array.from(n, (v) => v % 10).join("");
    if (!/^(\d)\1{3}$/.test(code)) return code;
  }
}

/** What a newly locked room starts with: the host types their own over it. */
const DEFAULT_PASSCODE = "0000";

/**
 * Host: the room's passcode. On, friends need the room code and these 4 digits to come in;
 * without them they can ask, and you see them in "Asking to join" (no pop-up). Off, the
 * code alone opens the waiting room, and after the start people ask with a pop-up.
 *
 * Everything answers at once: the switch, the digits and New code change on screen straight
 * away and are saved behind (in order); a failed save puts back what the room has.
 */
export function PasscodeControl({ conn, room }: { conn: RoomConnection; room: RoomDTO }) {
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  /** A change on its way to the server (undefined: none; null: turning it off). */
  const [want, setWant] = useState<string | null | undefined>(undefined);
  /** Digits being typed, until there are four. */
  const [typing, setTyping] = useState<string | null>(null);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const seq = useRef(0);
  const on = want !== undefined ? want !== null : room.locked;
  const shown = typing ?? (want !== undefined ? want : room.passcode) ?? "";
  const save = (passcode: string | null) => {
    setWant(passcode);
    const mine = ++seq.current;
    queue.current = queue.current.then(async () => {
      try {
        await conn.act({ action: "passcode", passcode });
        if (mine === seq.current) setWant(undefined); // the room has it now
      } catch (err) {
        if (mine === seq.current) setWant(undefined);
        toast.error(err instanceof ApiError ? err.message : "Couldn't save that. Try again.");
      }
    });
  };
  const focusDigits = () =>
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.select();
    });
  return (
    <div data-testid="passcode-control" data-saving={want !== undefined ? "true" : "false"}>
      <label className="flex cursor-pointer items-center gap-3">
        <span
          className={cn(
            "flex size-10 shrink-0 items-center justify-center rounded-full transition-colors duration-150",
            on ? "bg-midnight text-sunshine" : "bg-paper text-dim",
          )}
          aria-hidden
        >
          {on ? <Lock size={18} /> : <LockOpen size={18} />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[15px] font-bold">Passcode</span>
          <span className="block text-[12.5px] leading-snug text-dim">
            {on
              ? "Friends enter these 4 digits to join. Without them, they ask you."
              : "Anyone with the room code can join."}
          </span>
        </span>
        <Switch.Root
          checked={on}
          onCheckedChange={(v) => {
            setTyping(null);
            save(v ? DEFAULT_PASSCODE : null);
            if (v) focusDigits();
          }}
          aria-label="Passcode"
          data-testid="passcode-switch"
          className="relative h-7 w-12 shrink-0 rounded-full bg-elev transition-colors duration-150 data-[state=checked]:bg-grass"
        >
          <Switch.Thumb className="block size-5 translate-x-1 rounded-full bg-paper shadow-sm transition-transform duration-150 ease-out data-[state=checked]:translate-x-6" />
        </Switch.Root>
      </label>
      {on && (
        <div className="settle-in mt-3 flex items-center gap-2 pl-[52px]">
          <input
            ref={input}
            value={shown}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => {
              const v = e.target.value.replace(/\D/g, "").slice(0, 4);
              if (v.length === 4) {
                setTyping(null);
                if (v !== (want !== undefined ? want : room.passcode)) save(v);
              } else setTyping(v);
            }}
            onBlur={() => setTyping(null)} // unfinished: keep the saved one
            inputMode="numeric"
            autoComplete="off"
            maxLength={4}
            aria-label="Passcode digits"
            data-testid="passcode-digits"
            className="h-12 w-[7.5rem] rounded-2xl bg-paper text-center font-mono text-[24px] font-extrabold tracking-[0.35em] outline-none focus-visible:ring-2 focus-visible:ring-midnight"
          />
          <button
            type="button"
            onClick={() => {
              setTyping(null);
              save(randomPasscode());
            }}
            data-testid="passcode-new"
            className="flex h-11 items-center gap-1.5 rounded-full px-3.5 text-[13px] font-semibold text-dim hover:bg-paper hover:text-fg active:scale-95"
          >
            <RefreshCw size={14} aria-hidden />
            New code
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * Host: people asking to join, with Admit and Decline. `quietOnly`: just those who asked
 * while the room had a passcode (the rest get a pop-up in the room).
 */
export function AskingList({
  conn,
  room,
  quietOnly,
}: {
  conn: RoomConnection;
  room: RoomDTO;
  quietOnly?: boolean;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const list = room.requests.filter((q) => !quietOnly || q.quiet);
  if (list.length === 0) return null;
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
    <section aria-label="Asking to join" data-testid="asking-list">
      <h3 className="text-[13px] font-semibold text-dim">Asking to join</h3>
      <ul className="mt-2 space-y-1.5">
        {list.map((q) => (
          <li
            key={q.userId}
            className="flex items-center gap-2.5 rounded-[20px] bg-paper p-1.5 pl-2"
          >
            <span className="flex size-8 shrink-0 items-center justify-center overflow-hidden rounded-full bg-sunshine text-[13px] font-bold text-midnight">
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
            <span className="min-w-0 flex-1 truncate text-[14px] font-bold">{q.name}</span>
            <button
              type="button"
              disabled={busy === q.userId}
              onClick={() => void decide(q.userId, q.name, "decline")}
              aria-label={`Decline ${q.name}`}
              className="h-10 shrink-0 rounded-full px-3 text-[13px] font-semibold text-dim hover:bg-daylight disabled:opacity-50"
            >
              Decline
            </button>
            <button
              type="button"
              disabled={busy === q.userId}
              onClick={() => void decide(q.userId, q.name, "admit")}
              aria-label={`Admit ${q.name}`}
              className="flex h-10 shrink-0 items-center gap-1 rounded-full bg-midnight px-4 text-[13px] font-bold text-paper active:scale-95 disabled:opacity-50"
            >
              {busy === q.userId && <Spinner size={14} />}
              Admit
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * Host, in a running room: the lock in the room bar. Shows the passcode at a glance and
 * how many are quietly asking; opens the passcode control and their list.
 */
export function RoomLockButton({ conn, room }: { conn: RoomConnection; room: RoomDTO }) {
  const quiet = room.requests.filter((q) => q.quiet).length;
  return (
    <Popover.Root>
      <Popover.Trigger
        data-testid="room-lock"
        aria-label={
          room.locked ? `Passcode on${quiet ? `, ${quiet} asking to join` : ""}` : "Passcode off"
        }
        className={cn(
          "relative flex h-11 shrink-0 items-center gap-1.5 rounded-full px-3.5 text-[13px] font-bold transition-colors",
          room.locked ? "bg-midnight text-sunshine" : "bg-daylight text-dim hover:bg-elev",
        )}
      >
        {room.locked ? <Lock size={15} aria-hidden /> : <LockOpen size={15} aria-hidden />}
        {room.locked && <span className="font-mono tracking-[0.18em]">{room.passcode}</span>}
        {quiet > 0 && (
          <span className="absolute -top-1 -right-1 flex size-5 items-center justify-center rounded-full bg-tangerine text-[11px] font-extrabold text-midnight tabular-nums">
            {quiet}
          </span>
        )}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="bottom"
          align="center"
          sideOffset={10}
          collisionPadding={12}
          aria-label="Who can join"
          className="dt-float z-50 w-[min(92vw,340px)] space-y-4 rounded-card bg-daylight p-4 shadow-[0_18px_48px_-18px_rgba(16,16,20,0.45)] outline-none data-[state=closed]:animate-[pop-out_90ms_ease-in_both] data-[state=open]:animate-[pop-in_150ms_cubic-bezier(.2,.9,.3,1.15)]"
        >
          <PasscodeControl conn={conn} room={room} />
          <AskingList conn={conn} room={room} quietOnly />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
