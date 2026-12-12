"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { ArrowLeft, Loader2, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ApiError } from "@/lib/api/errors";
import { formatRoomCode } from "@/lib/rooms/codes";
import { roomsApi } from "@/lib/rooms/client";
import type { RoomPreviewDTO } from "@/lib/rooms/schemas";
import { cn } from "@/lib/utils";
import { ModeArt, MODE_COPY } from "./mode-art";

/** Someone opened an invite link: what the room is, and a button to join it. */
export function JoinRoomScreen({ preview }: { preview: RoomPreviewDTO }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const join = async () => {
    setBusy(true);
    setError(null);
    try {
      await roomsApi.join(preview.code);
      router.refresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't join. Try again.");
      setBusy(false);
    }
  };
  const copy = MODE_COPY[preview.mode];
  return (
    <main className="flex min-h-dvh items-center justify-center bg-daylight p-4">
      <div className="w-full max-w-md overflow-hidden rounded-[32px] bg-paper">
        <div className={cn("px-8 pt-8 pb-4", copy.bg)}>
          <ModeArt mode={preview.mode} className="mx-auto max-w-[200px]" />
        </div>
        <div className="p-8">
          <p className="text-[13px] font-semibold text-dim">
            {preview.hostName} invited you · {copy.title}
          </p>
          <h1 className="mt-1 text-3xl font-extrabold tracking-tight">{preview.name}</h1>
          <p className="mt-2 text-[15px] text-dim">{copy.blurb}</p>
          <p className="mt-4 flex items-center gap-2 text-[14px] font-semibold">
            <Users size={16} aria-hidden /> {preview.people}{" "}
            {preview.people === 1 ? "person" : "people"} in the room ·{" "}
            <span className="font-mono tracking-wider">{formatRoomCode(preview.code)}</span>
          </p>
          {preview.joinable ? (
            <Button size="lg" className="mt-6 w-full" onClick={join} disabled={busy}>
              {busy && <Loader2 size={18} className="animate-spin" aria-hidden />}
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
            <p role="alert" className="mt-3 text-[13px] font-semibold text-danger">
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
