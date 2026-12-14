"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Sparkles as SparkleIcon } from "lucide-react";

/**
 * A banner's little badge that never sits still: every few seconds the words roll up and a
 * new line rises in (a small bounce, a soft blur), the pill eases to the new width and the
 * sparkle gives a twirl. The first line is the one screen readers get (the rest is play).
 * Stops while the tab is hidden; with reduced motion it stays on the first line.
 */
export function RotatingBadge({
  phrases,
  every = 3600,
}: {
  phrases: readonly string[];
  every?: number;
}) {
  const [{ at, was }, setShow] = useState<{ at: number; was: number | null }>({
    at: 0,
    was: null,
  });
  const box = useRef<HTMLSpanElement>(null);
  const now = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (phrases.length < 2) return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const t = setInterval(() => {
      if (document.hidden) return;
      setShow((s) => ({ at: (s.at + 1) % phrases.length, was: s.at }));
    }, every);
    return () => clearInterval(t);
  }, [phrases.length, every]);

  // The pill follows the words' width (measured, so it can ease from one to the next).
  useLayoutEffect(() => {
    const b = box.current;
    const n = now.current;
    if (!b || !n) return;
    b.style.width = `${n.offsetWidth}px`;
  }, [at]);

  return (
    <span className="rise inline-flex items-center gap-1.5 rounded-full bg-paper px-3 py-1 text-[13px] font-semibold">
      <SparkleIcon key={at} size={14} aria-hidden className="badge-twirl shrink-0 text-tangerine" />
      <span className="sr-only">{phrases[0]}</span>
      <span
        ref={box}
        aria-hidden
        data-testid="banner-badge"
        className="relative inline-block h-[1.35em] overflow-hidden whitespace-nowrap transition-[width] duration-500 ease-[cubic-bezier(.2,.9,.3,1.1)]"
      >
        {was !== null && (
          <span
            key={`out-${was}`}
            className="badge-out absolute top-0 left-0"
            onAnimationEnd={() => setShow((s) => ({ ...s, was: null }))}
          >
            {phrases[was]}
          </span>
        )}
        <span
          key={`in-${at}`}
          ref={now}
          className={was === null ? "inline-block" : "badge-in inline-block"}
        >
          {phrases[at]}
        </span>
      </span>
    </span>
  );
}
