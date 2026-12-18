"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePlanFeatures } from "@/lib/billing/use-features";
import { Clapperboard, Download, RotateCcw, Share2 } from "lucide-react";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { buttonClasses } from "@/components/ui/button";
import type { TimelapseArtist, TimelapseResult } from "@/lib/drawing/timelapse";
import type { RoomDTO } from "@/lib/rooms/schemas";
import { currentCanvasEpoch } from "@/lib/drawing/canvas-identity";
import { cn } from "@/lib/utils";

/** Everyone in the room, for the video's captions. */
export function timelapseArtists(room: RoomDTO): TimelapseArtist[] {
  return room.participants.map((p) => ({ id: p.userId, name: p.name, color: p.color }));
}

/** Videos made on this page, by canvas: opening one again shows it at once. */
type CachedVideo = { epoch: number; result: TimelapseResult; url: string };
const made = new Map<string, CachedVideo>();

function fileName(title: string, ext: string) {
  const slug =
    title
      .toLowerCase()
      .replace(/['’]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 60) || "drawing";
  return `${slug}-timelapse.${ext}`;
}

type Props = {
  canvasId: string;
  /** "Ada's canvas": the dialog's subject and the file name. */
  title: string;
  artists: TimelapseArtist[];
  /** A relay's turns: the video says "Turn 2 of 3". */
  turns?: number;
  /** "pill": a button in a row; "overlay": a small button on a picture's corner. */
  look?: "pill" | "overlay";
  className?: string;
};

/** "Timelapse": makes a short video of how a canvas was drawn, to watch and save. */
export function TimelapseButton({ look = "pill", className, ...props }: Props) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <button
        type="button"
        onClick={() => setOpen(true)}
        data-testid="timelapse-open"
        aria-label={look === "overlay" ? `Timelapse of ${props.title}` : undefined}
        className={cn(
          look === "pill"
            ? "flex h-11 items-center gap-1.5 rounded-full bg-paper px-4 text-[13px] font-bold shadow-[0_1px_2px_rgba(16,16,20,0.06)] hover:bg-elev active:scale-95"
            : "flex h-9 items-center gap-1.5 rounded-full bg-paper/95 px-3 text-[12px] font-bold shadow-[0_2px_10px_rgba(16,16,20,0.18)] backdrop-blur hover:bg-paper active:scale-95",
          className,
        )}
      >
        <Clapperboard size={look === "pill" ? 15 : 14} aria-hidden />
        Timelapse
      </button>
      {open && (
        <DialogContent
          title="Timelapse"
          description={`How ${props.title.replace(/^Your/, "your")} was drawn, sped up.`}
          className="sm:max-w-2xl"
        >
          <TimelapseBody {...props} />
        </DialogContent>
      )}
    </Dialog>
  );
}

/**
 * Makes (or finds, if this page made it already) the timelapse of a canvas: the video once
 * it's ready, how far along it is, and what went wrong.
 */
function useTimelapse({ canvasId, artists, turns }: Pick<Props, "canvasId" | "artists" | "turns">) {
  const [video, setVideo] = useState<CachedVideo | null>(null);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const artistsKey = JSON.stringify(artists);

  useEffect(() => {
    const ac = new AbortController();
    let last = 0;
    void (async () => {
      try {
        const epoch = await currentCanvasEpoch(canvasId, ac.signal);
        const cached = made.get(canvasId);
        if (cached?.epoch === epoch) {
          if (!ac.signal.aborted) setVideo(cached);
          return;
        }
        const { makeTimelapse } = await import("@/lib/drawing/timelapse");
        const result = await makeTimelapse({
          canvasId,
          epoch,
          artists: JSON.parse(artistsKey) as TimelapseArtist[],
          turns,
          signal: ac.signal,
          onProgress: (p) => {
            // Re-render at most every whole percent.
            const pct = Math.floor(p * 100);
            if (pct !== last) setProgress((last = pct) / 100);
          },
        });
        if (ac.signal.aborted) return;
        const previous = made.get(canvasId);
        if (previous && previous.epoch > epoch) return;
        const entry = { epoch, result, url: URL.createObjectURL(result.blob) };
        if (previous) URL.revokeObjectURL(previous.url);
        made.set(canvasId, entry);
        setVideo(entry);
      } catch (err) {
        if (ac.signal.aborted) return;
        setError(err instanceof Error && err.message ? err.message : "The video couldn't be made.");
      }
    })();
    return () => ac.abort();
  }, [canvasId, artistsKey, turns, attempt]);

  const retry = () => {
    setError(null);
    setProgress(0);
    setAttempt((a) => a + 1);
  };
  return { video, progress, error, retry };
}

/**
 * The results carousel's "Play it back": the timelapse playing over the picture, once from
 * the first line to the last; `onEnd` when it's over (the picture shows again).
 */
export function TimelapsePlayer({
  onEnd,
  ...props
}: Pick<Props, "canvasId" | "artists" | "turns"> & { onEnd: () => void }) {
  const { video, progress, error, retry } = useTimelapse(props);
  return (
    <div
      className="absolute inset-0 z-10 flex items-center justify-center bg-[#e9e9f1]"
      data-testid="replay"
    >
      {video ? (
        <video
          key={video.url}
          src={video.url}
          autoPlay
          muted
          playsInline
          onEnded={onEnd}
          data-testid="replay-video"
          className="pop-in size-full object-contain"
        />
      ) : error ? (
        <div role="alert" className="flex flex-col items-center gap-3 p-6 text-center">
          <p className="max-w-sm text-[14px] font-semibold">{error}</p>
          <button
            type="button"
            onClick={retry}
            className={buttonClasses({ variant: "paper", size: "sm" })}
          >
            <RotateCcw size={14} aria-hidden /> Try again
          </button>
        </div>
      ) : (
        <Making progress={progress} label="Getting the replay ready" />
      )}
    </div>
  );
}

/** The reel turning, a percentage and a bar, while a video is made. */
function Making({ progress, label }: { progress: number; label: string }) {
  return (
    <div
      className="flex flex-col items-center justify-center gap-4 p-6"
      data-testid="timelapse-making"
    >
      <ReelMark progress={progress} />
      <p className="text-[14px] font-bold tabular-nums" aria-live="polite">
        {label}… {Math.round(progress * 100)}%
      </p>
      <div
        className="h-1.5 w-48 overflow-hidden rounded-full bg-midnight/10"
        role="progressbar"
        aria-label={label}
        aria-valuenow={Math.round(progress * 100)}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div
          className="h-full rounded-full bg-midnight transition-[width] duration-200"
          style={{ width: `${progress * 100}%` }}
        />
      </div>
    </div>
  );
}

function TimelapseBody({ canvasId, title, artists, turns }: Props) {
  const features = usePlanFeatures();
  const pro = features.data?.pro === true;
  const { video, progress, error, retry } = useTimelapse({ canvasId, artists, turns });

  const ratio = `${video?.result.width ?? 16} / ${video?.result.height ?? 9}`;
  const share = async () => {
    if (!video || !pro) return;
    const current = await features.refetch();
    if (current.isError || !current.data?.pro) return;
    const file = new File([video.result.blob], fileName(title, video.result.ext), {
      type: video.result.blob.type,
    });
    try {
      await navigator.share({ files: [file], title: `${title}: timelapse` });
    } catch {
      /* closed the share sheet */
    }
  };
  const canShare =
    video !== null &&
    typeof navigator !== "undefined" &&
    typeof navigator.canShare === "function" &&
    navigator.canShare({
      files: [new File([], fileName(title, video.result.ext), { type: video.result.blob.type })],
    });

  return (
    <div data-testid="timelapse">
      <div
        className="relative mx-auto max-h-[60dvh] w-full overflow-hidden rounded-[18px] bg-[#e9e9f1]"
        style={{ aspectRatio: ratio }}
      >
        {video ? (
          <video
            key={video.url}
            src={video.url}
            autoPlay
            loop
            muted
            playsInline
            controls
            controlsList={pro ? undefined : "nodownload"}
            disablePictureInPicture={!pro}
            data-testid="timelapse-video"
            className="pop-in absolute inset-0 size-full object-contain"
          />
        ) : error ? (
          <div
            role="alert"
            className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center"
          >
            <p className="max-w-sm text-[14px] font-semibold">{error}</p>
            <button
              type="button"
              onClick={retry}
              className={buttonClasses({ variant: "paper", size: "sm" })}
            >
              <RotateCcw size={14} aria-hidden /> Try again
            </button>
          </div>
        ) : (
          <div className="absolute inset-0 flex items-center justify-center">
            <Making progress={progress} label="Making the video" />
          </div>
        )}
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <p className="mr-auto text-[13px] text-dim tabular-nums">
          {video
            ? `${Math.round(video.result.seconds)} s · ${video.result.width}×${video.result.height} · ${video.result.ext.toUpperCase()}`
            : "Drawn again stroke by stroke, at full quality."}
        </p>
        {canShare && pro && (
          <button
            type="button"
            onClick={() => void share()}
            className={buttonClasses({ variant: "secondary" })}
          >
            <Share2 size={16} aria-hidden /> Share
          </button>
        )}
        {pro ? (
          <a
            onClick={async (event) => {
              event.preventDefault();
              if (!video) return;
              const current = await features.refetch();
              if (current.isError || !current.data?.pro) return;
              const link = document.createElement("a");
              link.href = video.url;
              link.download = fileName(title, video.result.ext);
              link.click();
            }}
            href={video?.url}
            download={video ? fileName(title, video.result.ext) : undefined}
            aria-disabled={!video}
            data-testid="timelapse-save"
            className={buttonClasses({
              className: cn(!video && "pointer-events-none opacity-50"),
            })}
          >
            <Download size={16} aria-hidden /> Save video
          </a>
        ) : (
          <Link
            href="/settings/plan"
            data-testid="timelapse-upgrade"
            className={buttonClasses({ variant: "secondary" })}
          >
            Save video with Pro
          </Link>
        )}
      </div>
      <p className="mt-3 text-xs text-dim">
        Playback is free. Pro saves the browser-supported video format. GIF export is coming soon.
      </p>
    </div>
  );
}

/** A film reel turning while the video is made (still when motion is reduced). */
function ReelMark({ progress }: { progress: number }) {
  return (
    <svg width="64" height="64" viewBox="0 0 64 64" aria-hidden>
      <circle cx="32" cy="32" r="28" fill="#fff" />
      <circle
        cx="32"
        cy="32"
        r="28"
        fill="none"
        stroke="#101014"
        strokeWidth="4"
        strokeLinecap="round"
        strokeDasharray={`${progress * 176} 176`}
        transform="rotate(-90 32 32)"
      />
      <g className="[transform-origin:32px_32px] motion-safe:animate-[spin_2.4s_linear_infinite]">
        {[0, 72, 144, 216, 288].map((a) => (
          <circle
            key={a}
            cx={32 + 11 * Math.cos((a * Math.PI) / 180)}
            cy={32 + 11 * Math.sin((a * Math.PI) / 180)}
            r="4.2"
            fill="#101014"
            opacity="0.85"
          />
        ))}
        <circle cx="32" cy="32" r="2.6" fill="#ffd84d" />
      </g>
    </svg>
  );
}
