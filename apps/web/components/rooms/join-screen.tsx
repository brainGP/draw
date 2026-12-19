"use client";

import Link from "@/components/i18n/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { ArrowLeft, Hourglass, Lock, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ApiError } from "@/lib/api/errors";
import { formatRoomCode } from "@/lib/rooms/codes";
import { roomsApi } from "@/lib/rooms/client";
import type { RoomPreviewDTO } from "@/lib/rooms/schemas";
import { cn } from "@/lib/utils";
import { ModeArt, MODE_TINT } from "./mode-art";
import { useLocale, useMessages } from "@/lib/i18n/client";
import { format, plural } from "@/lib/i18n/format";
import { Spinner } from "@/components/ui/spinner";
import { headingClasses } from "@/components/ui/typography";
import { cardClasses } from "@/components/ui/card";

/** Someone opened an invite link: what the room is, and a button to join it. */
export function JoinRoomScreen({ preview }: { preview: RoomPreviewDTO }) {
  const router = useRouter();
  const t = useMessages();
  const locale = useLocale();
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
      setError(err instanceof ApiError ? err.message : t.join.failed);
      if (opts.passcode) setDigits(""); // wrong: ready for another try
    } finally {
      setBusy(false);
    }
  };
  // Waiting for the host: look again every few seconds (the page swaps to the room once in).
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => router.refresh(), 3_000);
    return () => clearInterval(timer);
  }, [waiting, router]);
  const host = preview.hostName;
  const copy = t.modes[preview.mode];
  const j = t.join;
  return (
    <main className="flex min-h-dvh items-center justify-center bg-daylight p-4">
      <div
        className={cardClasses({
          padding: "none",
          className: "pop-in w-full max-w-md overflow-hidden",
        })}
      >
        <div className={cn("px-8 pt-8 pb-4", MODE_TINT[preview.mode])}>
          <ModeArt mode={preview.mode} className="mx-auto max-w-[200px]" />
        </div>
        <div className="p-8">
          <p className="text-[13px] font-semibold text-dim">
            {format(j.invitedBy, { host, mode: copy.title })}
          </p>
          <h1 className={headingClasses("page", "mt-1")}>{preview.name}</h1>
          <p className="mt-2 text-[15px] text-dim">{copy.blurb}</p>
          <p className="mt-4 flex items-center gap-2 text-[14px] font-semibold">
            <Users size={16} aria-hidden /> {plural(locale, j.people, preview.people)} ·{" "}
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
                  <Lock size={15} aria-hidden /> {j.passcodeLabel}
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
                    {j.join}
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
                    {format(j.askedWaiting, { host })}
                    <span className="mt-0.5 block text-[12.5px] font-medium text-midnight/70">
                      {j.keepOpenOrPasscode}
                    </span>
                  </span>
                </div>
              ) : (
                <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-[20px] bg-daylight p-3 pl-4">
                  <span className="text-[13.5px] font-semibold text-dim">
                    {preview.request === "declined" ? format(j.declined, { host }) : j.noPasscode}
                  </span>
                  <Button
                    variant="secondary"
                    size="sm"
                    className="bg-paper"
                    disabled={busy}
                    onClick={() => void join({ ask: true })}
                  >
                    {preview.request === "declined" ? j.askAgain : format(j.askHost, { host })}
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
                  {format(j.askedWaiting, { host })}
                  <span className="mt-0.5 block text-[12.5px] font-medium text-midnight/70">
                    {j.keepOpen}
                  </span>
                </span>
              </div>
            ) : (
              <>
                <p className="mt-6 rounded-[20px] bg-daylight p-4 text-[14px] font-semibold">
                  {format(preview.request === "declined" ? j.declinedAskAgain : j.started, {
                    host,
                  })}
                </p>
                <Button
                  size="lg"
                  className="mt-3 w-full"
                  onClick={() => void join()}
                  disabled={busy}
                >
                  {busy && <Spinner size={18} />}
                  {preview.request === "declined" ? j.askAgain : j.askToJoin}
                </Button>
              </>
            )
          ) : preview.joinable ? (
            <Button size="lg" className="mt-6 w-full" onClick={() => void join()} disabled={busy}>
              {busy && <Spinner size={18} />}
              {j.joinRoom}
            </Button>
          ) : (
            <p
              role="status"
              className="mt-6 rounded-[20px] bg-daylight p-4 text-[14px] font-semibold"
            >
              {preview.status === "ended" ? j.ended : j.closed}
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
            <ArrowLeft size={16} aria-hidden /> {t.common.backToCanvases}
          </Link>
        </div>
      </div>
    </main>
  );
}
