"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { ArrowLeft, Hourglass, Lock, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ApiError } from "@/lib/api/errors";
import { formatRoomCode } from "@/lib/rooms/codes";
import { roomsApi } from "@/lib/rooms/client";
import type { RoomPreviewDTO } from "@/lib/rooms/schemas";
import { cn } from "@/lib/utils";
import { ModeArt, MODE_COPY } from "./mode-art";
import { Spinner } from "@/components/ui/spinner";
import { headingClasses } from "@/components/ui/typography";
import { cardClasses } from "@/components/ui/card";

/** Someone opened an invite link: what the room is, and a button to join it. */
export function JoinRoomScreen({ preview }: { preview: RoomPreviewDTO }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const waiting = preview.request === "pending";
  const [digits, setDigits] = useState("");
  const join = async (opts: { passcode?: string; ask?: boolean } = {}) => {
    setBusy(true);
    setError(null);
    try {
      await roomsApi.join(preview.code, opts);
      router.refresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't join. Try again.");
      if (opts.passcode) setDigits(""); // wrong: ready for another try
    } finally {
      setBusy(false);
    }
  };
  // Waiting for the host: look again every few seconds (the page swaps to the room once in).
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(() => router.refresh(), 3_000);
    return () => clearInterval(t);
  }, [waiting, router]);
  const host = preview.hostName;
  const copy = MODE_COPY[preview.mode];
  return (
    <main className="flex min-h-dvh items-center justify-center bg-daylight p-4">
      <div
        className={cardClasses({
          padding: "none",
          className: "pop-in w-full max-w-md overflow-hidden",
        })}
      >
        <div className={cn("px-8 pt-8 pb-4", copy.bg)}>
          <ModeArt mode={preview.mode} className="mx-auto max-w-[200px]" />
        </div>
        <div className="p-8">
          <p className="text-[13px] font-semibold text-dim">
            {preview.hostName} invited you · {copy.title}
          </p>
          <h1 className={headingClasses("page", "mt-1")}>{preview.name}</h1>
          <p className="mt-2 text-[15px] text-dim">{copy.blurb}</p>
          <p className="mt-4 flex items-center gap-2 text-[14px] font-semibold">
            <Users size={16} aria-hidden /> {preview.people}{" "}
            {preview.people === 1 ? "person" : "people"} in the room ·{" "}
            <span className="font-mono tracking-wider">{formatRoomCode(preview.code)}</span>
          </p>
          {preview.joinable && preview.locked ? (
            <div className="mt-6" data-testid="join-passcode">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (digits.length === 4) void join({ passcode: digits });
                }}
              >
                <label
                  htmlFor="room-passcode"
                  className="flex items-center gap-2 text-[14px] font-bold"
                >
                  <Lock size={15} aria-hidden /> Enter the room&apos;s passcode
                </label>
                <div className="mt-2 flex gap-2">
                  <input
                    id="room-passcode"
                    value={digits}
                    onChange={(e) => {
                      const v = e.target.value.replace(/\D/g, "").slice(0, 4);
                      setDigits(v);
                      setError(null);
                      if (v.length === 4 && !busy) void join({ passcode: v });
                    }}
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={4}
                    placeholder="••••"
                    aria-invalid={error ? true : undefined}
                    aria-describedby={error ? "join-error" : undefined}
                    className="h-14 min-w-0 flex-1 rounded-2xl bg-daylight text-center font-mono text-[28px] font-extrabold tracking-[0.5em] outline-none placeholder:text-midnight/25 focus-visible:ring-2 focus-visible:ring-midnight"
                  />
                  <Button type="submit" size="lg" disabled={busy || digits.length < 4}>
                    {busy && <Spinner size={18} />}
                    Join
                  </Button>
                </div>
              </form>
              {waiting ? (
                <div
                  role="status"
                  data-testid="join-waiting"
                  className="mt-4 flex items-center gap-3 rounded-[20px] bg-sunshine/60 p-4 text-[14px] font-semibold"
                >
                  <Hourglass size={18} className="shrink-0 animate-pulse" aria-hidden />
                  <span>
                    Asked! Waiting for {host} to let you in…
                    <span className="mt-0.5 block text-[12.5px] font-medium text-midnight/70">
                      Keep this page open, or enter the passcode if you get it.
                    </span>
                  </span>
                </div>
              ) : (
                <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-[20px] bg-daylight p-3 pl-4">
                  <span className="text-[13.5px] font-semibold text-dim">
                    {preview.request === "declined"
                      ? `${host} didn't let you in this time.`
                      : "No passcode?"}
                  </span>
                  <Button
                    variant="secondary"
                    size="sm"
                    className="bg-paper"
                    disabled={busy}
                    onClick={() => void join({ ask: true })}
                  >
                    {preview.request === "declined" ? "Ask again" : `Ask ${host} to let you in`}
                  </Button>
                </div>
              )}
            </div>
          ) : preview.joinable && preview.needsApproval ? (
            waiting ? (
              <div
                role="status"
                data-testid="join-waiting"
                className="mt-6 flex items-center gap-3 rounded-[20px] bg-sunshine/60 p-4 text-[14px] font-semibold"
              >
                <Hourglass size={18} className="shrink-0 animate-pulse" aria-hidden />
                <span>
                  Asked! Waiting for {host} to let you in…
                  <span className="mt-0.5 block text-[12.5px] font-medium text-midnight/70">
                    Keep this page open: you&apos;ll go straight in.
                  </span>
                </span>
              </div>
            ) : (
              <>
                <p className="mt-6 rounded-[20px] bg-daylight p-4 text-[14px] font-semibold">
                  {preview.request === "declined"
                    ? `${host} didn't let you in this time. You can ask again.`
                    : `They've already started. Ask ${host} to let you in.`}
                </p>
                <Button
                  size="lg"
                  className="mt-3 w-full"
                  onClick={() => void join()}
                  disabled={busy}
                >
                  {busy && <Spinner size={18} />}
                  {preview.request === "declined" ? "Ask again" : "Ask to join"}
                </Button>
              </>
            )
          ) : preview.joinable ? (
            <Button size="lg" className="mt-6 w-full" onClick={() => void join()} disabled={busy}>
              {busy && <Spinner size={18} />}
              Join the room
            </Button>
          ) : (
            <p
              role="status"
              className="mt-6 rounded-[20px] bg-daylight p-4 text-[14px] font-semibold"
            >
              {preview.status === "ended"
                ? "This room has ended."
                : "This room can't take anyone new right now. Ask the host for a new room."}
            </p>
          )}
          {error && (
            <p id="join-error" role="alert" className="mt-3 text-[13px] font-semibold text-danger">
              {error}
            </p>
          )}
          <Link
            href="/canvas"
            className="mt-6 inline-flex items-center gap-1.5 text-[14px] font-semibold text-dim hover:text-fg"
          >
            <ArrowLeft size={16} aria-hidden /> Back to your canvases
          </Link>
        </div>
      </div>
    </main>
  );
}
