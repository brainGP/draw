import { cn } from "@/lib/utils";

/**
 * Original decorative motif: chunky, overlapping brush strokes in the brand colours that
 * "draw themselves" once (CSS stroke-dash animation, off under prefers-reduced-motion).
 */
const STROKES = [
  { d: "M40 300 C 140 120, 260 120, 330 230 S 520 360, 620 180", color: "var(--sunshine)", w: 64 },
  {
    d: "M120 400 C 220 300, 360 420, 460 320 S 640 240, 720 330",
    color: "var(--bubblegum)",
    w: 52,
  },
  { d: "M260 90 C 320 170, 420 60, 500 120 S 640 120, 700 60", color: "var(--grass)", w: 40 },
  { d: "M580 420 q 40 -60 90 -20 t 80 -30", color: "var(--tangerine)", w: 34 },
];

export function StrokeMotif({
  className,
  animate = true,
}: {
  className?: string;
  animate?: boolean;
}) {
  return (
    <svg viewBox="0 0 760 460" className={cn("h-auto", className)} aria-hidden="true">
      {STROKES.map((s, i) => (
        <path
          key={i}
          d={s.d}
          pathLength={1}
          fill="none"
          stroke={s.color}
          strokeWidth={s.w}
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeDasharray={animate ? "1" : undefined}
          style={
            animate
              ? { animation: `draw-in 1.1s ${0.15 + i * 0.18}s cubic-bezier(.6,0,.2,1) both` }
              : undefined
          }
        />
      ))}
      <circle cx="660" cy="250" r="18" fill="var(--midnight)" />
      <circle cx="96" cy="190" r="12" fill="var(--paper)" />
    </svg>
  );
}
