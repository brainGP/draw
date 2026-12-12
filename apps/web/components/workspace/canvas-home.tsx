"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowRight } from "lucide-react";
import type { Studio } from "@/lib/drawing/studio";

/**
 * Panned or zoomed far away from your canvas? A pill on the edge of the view points back to
 * it; tap to fit it again.
 */
export function CanvasHome({
  studio,
  label = "Back to your canvas",
}: {
  studio: Studio;
  label?: string;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const arrow = useRef<SVGSVGElement>(null);
  const [shown, setShown] = useState(false);

  useEffect(() => {
    let raf = 0;
    const update = () => {
      raf = 0;
      const g = studio.homeGuide();
      setShown(g !== null);
      const el = ref.current;
      if (!g || !el) return;
      el.style.left = `${Math.round(g.x)}px`;
      el.style.top = `${Math.round(g.y)}px`;
      if (arrow.current) arrow.current.style.transform = `rotate(${g.angle}rad)`;
    };
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(update);
    };
    update();
    const off = studio.subscribeView(schedule);
    return () => {
      off();
      if (raf) cancelAnimationFrame(raf);
    };
  }, [studio]);

  // Re-place right after it appears (the ref only exists once shown).
  useEffect(() => {
    if (!shown) return;
    const g = studio.homeGuide();
    const el = ref.current;
    if (!g || !el) return;
    el.style.left = `${Math.round(g.x)}px`;
    el.style.top = `${Math.round(g.y)}px`;
    if (arrow.current) arrow.current.style.transform = `rotate(${g.angle}rad)`;
  }, [shown, studio]);

  if (!shown) return null;
  return (
    <button
      ref={ref}
      type="button"
      data-testid="canvas-home"
      onClick={() => studio.fit()}
      className="pop-in absolute z-[12] flex h-10 -translate-x-1/2 -translate-y-1/2 items-center gap-2 rounded-full bg-midnight py-1 pr-4 pl-1 text-[13px] font-bold whitespace-nowrap text-paper shadow-[0_10px_28px_-10px_rgba(16,16,20,0.6)] active:scale-95"
    >
      <span className="flex size-8 items-center justify-center rounded-full bg-sunshine text-midnight">
        <ArrowRight
          ref={arrow}
          size={16}
          aria-hidden
          className="transition-transform duration-150"
        />
      </span>
      {label}
    </button>
  );
}
