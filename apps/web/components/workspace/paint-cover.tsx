"use client";

import { useEffect, useRef, useState } from "react";
import type { Studio, StudioState } from "@/lib/drawing/studio";

/**
 * While a canvas with lots on it paints for the first time, its tiles would appear one by
 * one. This covers that: the artboard shows the canvas's last thumbnail (softly blurred, with
 * a band of light sweeping across, or a plain sheet when there's none) exactly where the
 * drawing will be, and a pill shows real progress. When everything in view is drawn, the
 * cover fades away and the sharp drawing is simply there. Never takes input: pressing the
 * canvas ends it at once (Studio.endFirstPaint).
 */
export function PaintCover({
  studio,
  painting,
  width,
  height,
  thumbnailUrl,
}: {
  studio: Studio;
  painting: StudioState["painting"];
  width: number;
  height: number;
  thumbnailUrl: string | null;
}) {
  const board = useRef<HTMLDivElement>(null);
  const pill = useRef<HTMLDivElement>(null);
  // Stays mounted for the fade-out after painting ends.
  const [shown, setShown] = useState(painting !== null);
  const [leaving, setLeaving] = useState(false);
  const [imgOk, setImgOk] = useState(true);

  if (painting && (!shown || leaving)) {
    setShown(true);
    setLeaving(false);
  } else if (!painting && shown && !leaving) setLeaving(true);

  useEffect(() => {
    if (!leaving) return;
    const t = setTimeout(() => {
      setShown(false);
      setLeaving(false);
    }, 360);
    return () => clearTimeout(t);
  }, [leaving]);

  // Follow the camera: the preview sits exactly on the artboard.
  useEffect(() => {
    if (!shown) return;
    let raf = 0;
    const place = () => {
      raf = 0;
      const m = studio.viewMatrix();
      const el = board.current;
      if (!m || !el) return;
      el.style.transform = `matrix(${m.join(",")})`;
      // Soften the thumbnail's pixels (it's at most 512 px across), no more: about one of
      // its pixels, in canvas units (the board is scaled with the view).
      el.style.setProperty("--blur", `${(Math.max(width, height) / 512) * 0.7}px`);
      const p = pill.current;
      if (p) {
        // Under the middle of the artboard, kept on screen.
        const cx = m[0] * (width / 2) + m[2] * (height / 2) + m[4];
        const cy = m[1] * (width / 2) + m[3] * (height / 2) + m[5];
        p.style.left = `${Math.round(cx)}px`;
        p.style.top = `${Math.round(Math.min(window.innerHeight - 160, Math.max(120, cy)))}px`;
      }
    };
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(place);
    };
    place();
    const off = studio.subscribeView(schedule);
    window.addEventListener("resize", schedule);
    return () => {
      off();
      window.removeEventListener("resize", schedule);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [studio, shown, width, height]);

  if (!shown) return null;
  // Fading out: everything's drawn.
  const pct = painting?.total ? Math.round((painting.done / painting.total) * 100) : 100;
  return (
    <div
      aria-hidden={leaving}
      data-testid="paint-cover"
      className="pointer-events-none absolute inset-0 z-[5] overflow-hidden bg-[#e9e9f1] transition-opacity duration-300 ease-out"
      style={{ opacity: leaving ? 0 : 1 }}
    >
      <div
        ref={board}
        className="absolute top-0 left-0 origin-top-left overflow-hidden bg-paper"
        style={{ width, height }}
      >
        {thumbnailUrl && imgOk && (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={thumbnailUrl}
            alt=""
            onError={() => setImgOk(false)}
            className="absolute inset-0 size-full object-fill [filter:blur(var(--blur,1px))]"
          />
        )}
        <div
          className="skeleton absolute inset-0 rounded-none opacity-40 mix-blend-soft-light"
          data-tone="paper"
        />
      </div>
      <div
        ref={pill}
        role="status"
        className="absolute flex -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-2 rounded-3xl bg-midnight px-5 pt-3 pb-3.5 text-paper shadow-[0_14px_40px_-14px_rgba(16,16,20,0.55)]"
      >
        <span className="text-[13px] font-semibold whitespace-nowrap">
          Painting the drawing… <span className="tabular-nums">{pct}%</span>
        </span>
        <span className="h-1.5 w-44 overflow-hidden rounded-full bg-paper/15">
          <span
            className="block h-full rounded-full bg-sunshine transition-[width] duration-200 ease-out"
            style={{ width: `${Math.max(4, pct)}%` }}
          />
        </span>
      </div>
    </div>
  );
}
