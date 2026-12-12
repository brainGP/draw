import { cn } from "@/lib/utils";

/**
 * Original decorative motifs: chunky, overlapping brush strokes in the brand colours that
 * "draw themselves" once (CSS stroke-dash animation, off under prefers-reduced-motion).
 * With `brush`, a little paintbrush rides along the first stroke while it's painted
 * (SVG animateMotion, timed to match), then lifts away.
 *
 * Each page has its own `variant`, coloured to stand out on that page's background. Every
 * stroke either ends well inside the art (so its round cap shows) or runs right off it, so
 * no cap is ever cut by a banner's rounded corner. The art is 760 × 460; in the page
 * banners roughly x < 680 and y < 250 is visible.
 */
type Stroke = { d: string; color: string; w: number };
type Dot = { cx: number; cy: number; r: number; color: string };
export type MotifVariant = "classic" | "ribbon" | "loop" | "zigzag" | "swirl";

const C = {
  sunshine: "var(--sunshine)",
  bubblegum: "var(--bubblegum)",
  grass: "var(--grass)",
  tangerine: "var(--tangerine)",
  sky: "var(--sky)",
  midnight: "var(--midnight)",
  paper: "var(--paper)",
};

const MOTIFS: Record<MotifVariant, { strokes: Stroke[]; dots: Dot[] }> = {
  // Landing hero (sky): the original sweep.
  classic: {
    strokes: [
      { d: "M40 300 C 140 120, 260 120, 330 230 S 520 360, 620 180", color: C.sunshine, w: 64 },
      { d: "M120 400 C 220 300, 360 420, 460 320 S 640 240, 720 330", color: C.bubblegum, w: 52 },
      { d: "M260 90 C 320 170, 420 60, 500 120 S 640 120, 700 60", color: C.grass, w: 40 },
      { d: "M580 420 q 40 -60 90 -20 t 80 -30", color: C.tangerine, w: 34 },
    ],
    dots: [
      { cx: 660, cy: 250, r: 18, color: C.midnight },
      { cx: 96, cy: 190, r: 12, color: C.paper },
    ],
  },
  // Canvases (grass): a long ribbon with a little wave above it.
  ribbon: {
    strokes: [
      {
        d: "M70 250 C 130 120, 230 90, 300 170 S 430 250, 500 150 S 600 70, 630 130",
        color: C.sunshine,
        w: 60,
      },
      { d: "M180 480 C 260 330, 380 360, 470 285 S 640 235, 780 300", color: C.bubblegum, w: 54 },
      { d: "M370 62 q 50 -40 100 0 t 100 0", color: C.sky, w: 30 },
    ],
    dots: [
      { cx: 600, cy: 232, r: 16, color: C.midnight },
      { cx: 140, cy: 140, r: 11, color: C.paper },
      { cx: 250, cy: 48, r: 9, color: C.tangerine },
    ],
  },
  // Shared with me (sky): a loop-de-loop, like two people passing the brush.
  loop: {
    strokes: [
      {
        d: "M60 260 C 140 120, 260 100, 300 190 C 330 260, 250 300, 230 230 C 210 160, 330 110, 420 150 S 560 220, 630 140",
        color: C.sunshine,
        w: 54,
      },
      { d: "M340 480 C 430 340, 520 320, 600 270 S 720 200, 800 215", color: C.bubblegum, w: 50 },
      { d: "M470 60 C 510 25, 555 85, 600 55 S 640 35, 655 45", color: C.grass, w: 30 },
    ],
    dots: [
      { cx: 470, cy: 250, r: 14, color: C.midnight },
      { cx: 110, cy: 150, r: 11, color: C.paper },
      { cx: 380, cy: 60, r: 10, color: C.tangerine },
    ],
  },
  // Recently deleted (bubblegum): a bouncy zigzag, a scribble you can take back.
  zigzag: {
    strokes: [
      {
        d: "M80 220 L 165 120 L 250 220 L 335 120 L 420 220 L 505 120 L 590 205",
        color: C.sunshine,
        w: 46,
      },
      { d: "M300 480 C 400 350, 500 330, 590 285 S 710 215, 800 230", color: C.sky, w: 48 },
      { d: "M330 42 q 40 -30 80 0 t 80 0 t 80 0", color: C.grass, w: 26 },
    ],
    dots: [
      { cx: 640, cy: 120, r: 15, color: C.midnight },
      { cx: 120, cy: 120, r: 11, color: C.paper },
      { cx: 270, cy: 50, r: 9, color: C.tangerine },
    ],
  },
  // Profile (tangerine): a signature swirl.
  swirl: {
    strokes: [
      {
        d: "M90 250 C 110 110, 300 80, 360 170 C 410 250, 320 290, 280 235 C 245 190, 300 145, 350 170 S 520 240, 630 140",
        color: C.sunshine,
        w: 52,
      },
      { d: "M360 480 C 450 345, 540 320, 615 265 S 715 190, 800 205", color: C.sky, w: 50 },
      { d: "M450 60 C 490 20, 545 20, 565 60 S 625 95, 655 60", color: C.bubblegum, w: 30 },
    ],
    dots: [
      { cx: 470, cy: 245, r: 14, color: C.midnight },
      { cx: 150, cy: 120, r: 11, color: C.paper },
      { cx: 400, cy: 50, r: 9, color: C.grass },
    ],
  },
};

/** When the ridden stroke starts painting, and how long it takes (seconds). */
const BRUSH_BEGIN = 0.15;
const BRUSH_DUR = 1.1;

export function StrokeMotif({
  className,
  animate = true,
  brush = false,
  variant = "classic",
}: {
  className?: string;
  animate?: boolean;
  brush?: boolean;
  variant?: MotifVariant;
}) {
  const { strokes, dots } = MOTIFS[variant];
  return (
    <svg viewBox="0 0 760 460" className={cn("h-auto", className)} aria-hidden="true">
      {strokes.map((s, i) => {
        // The stroke the paintbrush rides is drawn by SMIL, on the same clock as the brush's
        // animateMotion, so paint and brush move exactly together. (A CSS animation runs on
        // the page's clock, which starts at a different moment and drifts from SMIL's.)
        const ridden = animate && brush && i === 0;
        return (
          <path
            key={i}
            d={s.d}
            pathLength={1}
            fill="none"
            stroke={s.color}
            strokeWidth={s.w}
            strokeLinecap="round"
            strokeLinejoin="round"
            // One dash the length of the path and a longer gap, so no second dash ever shows.
            strokeDasharray={animate ? "1 2" : undefined}
            strokeDashoffset={ridden ? 1 : undefined}
            // Reduced motion: a stylesheet value beats SMIL's animated attribute: fully drawn.
            className={ridden ? "motion-reduce:[stroke-dashoffset:0]" : undefined}
            style={
              animate && !ridden
                ? { animation: `draw-in 1.1s ${0.15 + i * 0.18}s cubic-bezier(.6,0,.2,1) both` }
                : undefined
            }
          >
            {ridden && (
              <animate
                attributeName="stroke-dashoffset"
                values="1;0"
                keyTimes="0;1"
                calcMode="spline"
                keySplines=".6 0 .2 1"
                begin={`${BRUSH_BEGIN}s`}
                dur={`${BRUSH_DUR}s`}
                fill="freeze"
              />
            )}
          </path>
        );
      })}
      {animate && brush && (
        <PaintBrush
          path={strokes[0].d}
          paint={strokes[0].color}
          begin={BRUSH_BEGIN}
          dur={BRUSH_DUR}
        />
      )}
      {dots.map((d, i) => (
        <circle key={i} cx={d.cx} cy={d.cy} r={d.r} fill={d.color} />
      ))}
    </svg>
  );
}

/**
 * The brand's brush (blue handle, white ferrule, bristles in the paint's colour) with its tip at (0, 0),
 * following `path` in step with the stroke's draw-in, then fading out. Hidden when the
 * visitor prefers reduced motion.
 */
function PaintBrush({
  path,
  paint,
  begin,
  dur,
}: {
  path: string;
  /** The colour on the bristles: the stroke it's painting. */
  paint: string;
  begin: number;
  dur: number;
}) {
  return (
    <g className="motion-reduce:hidden" opacity="0">
      <animate
        attributeName="opacity"
        values="0;1;1;0"
        keyTimes="0;0.08;0.85;1"
        begin={`${begin}s`}
        dur={`${dur + 0.35}s`}
        fill="freeze"
      />
      <animateMotion
        path={path}
        begin={`${begin}s`}
        dur={`${dur}s`}
        fill="freeze"
        calcMode="spline"
        keyPoints="0;1"
        keyTimes="0;1"
        keySplines=".6 0 .2 1"
      />
      <g transform="rotate(-35)">
        <rect
          x="-9"
          y="-150"
          width="18"
          height="96"
          rx="9"
          fill="var(--sky)"
          stroke="var(--midnight)"
          strokeWidth="5"
        />
        <rect
          x="-12"
          y="-62"
          width="24"
          height="22"
          rx="4"
          fill="var(--paper)"
          stroke="var(--midnight)"
          strokeWidth="5"
        />
        <path
          d="M-12 -42 C -14 -20, -6 -4, 0 0 C 6 -4, 14 -20, 12 -42 Z"
          fill={paint}
          stroke="var(--midnight)"
          strokeWidth="5"
          strokeLinejoin="round"
        />
      </g>
    </g>
  );
}
