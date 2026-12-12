import type { ReactNode } from "react";
import type { RoomMode } from "@/lib/rooms/constants";
import { cn } from "@/lib/utils";

const INK = "#101014";
const SHADOW = "rgba(16,16,20,0.14)";

/** A sheet of paper, sticker style: an offset shadow, white fill, dark outline. */
function Sheet({
  x,
  y,
  w,
  h,
  r = 10,
  rotate = 0,
  children,
}: {
  x: number;
  y: number;
  w: number;
  h: number;
  r?: number;
  rotate?: number;
  children?: ReactNode;
}) {
  return (
    <g transform={`rotate(${rotate} ${x + w / 2} ${y + h / 2})`}>
      <rect x={x + 3} y={y + 4} width={w} height={h} rx={r} fill={SHADOW} />
      <rect x={x} y={y} width={w} height={h} rx={r} fill="#fff" stroke={INK} strokeWidth="2.5" />
      {children}
    </g>
  );
}

/** A pencil whose tip points left from (x, y): body in `color`, wooden tip, dark lead. */
function Pencil({ x, y, color, rotate }: { x: number; y: number; color: string; rotate: number }) {
  return (
    <g transform={`translate(${x} ${y}) rotate(${rotate})`}>
      <rect x="2" y="-2" width="34" height="10" rx="2" fill={SHADOW} />
      <rect
        x="0"
        y="-5"
        width="34"
        height="10"
        rx="2.5"
        fill={color}
        stroke={INK}
        strokeWidth="2"
      />
      <rect
        x="27"
        y="-5"
        width="7"
        height="10"
        rx="2"
        fill="#ff8cbc"
        stroke={INK}
        strokeWidth="2"
      />
      <path
        d="M0 -5 L-11 0 L0 5 Z"
        fill="#f5d6a8"
        stroke={INK}
        strokeWidth="2"
        strokeLinejoin="round"
      />
      <path d="M-7 -1.9 L-11 0 L-7 1.9 Z" fill={INK} />
    </g>
  );
}

function Squiggle({ d, color, width = 6 }: { d: string; color: string; width?: number }) {
  return <path d={d} fill="none" stroke={color} strokeWidth={width} strokeLinecap="round" />;
}

/**
 * Sticker illustrations of the three ways to draw together (decorative: the mode's name
 * and description always sit next to them).
 */
export function ModeArt({ mode, className }: { mode: RoomMode; className?: string }) {
  const common = cn("h-auto w-full", className);
  if (mode === "shared")
    return (
      <svg viewBox="0 0 160 112" className={common} aria-hidden>
        {/* One canvas, two people's lines crossing, and both their pencils on it. */}
        <Sheet x={24} y={14} w={100} h={78} r={12} rotate={-3}>
          <Squiggle d="M38 70c10-24 22-30 34-16s22 6 30-12" color="#3b8ef0" />
          <Squiggle d="M40 38c16 4 30 26 62 22" color="#f2558e" />
          <path
            d="m74 24 2.6 5.4 5.9.9-4.3 4.1 1 5.9-5.2-2.8-5.2 2.8 1-5.9-4.3-4.1 5.9-.9Z"
            fill="#ffd43b"
            stroke={INK}
            strokeWidth="2"
            strokeLinejoin="round"
          />
        </Sheet>
        <Pencil x={112} y={40} color="#3b8ef0" rotate={-30} />
        <Pencil x={110} y={64} color="#f2558e" rotate={26} />
      </svg>
    );
  if (mode === "side-by-side")
    return (
      <svg viewBox="0 0 160 112" className={common} aria-hidden>
        {/* Two canvases next to each other: a sun on one, a flower on the other. */}
        <Sheet x={14} y={22} w={62} h={74} r={11} rotate={-6}>
          <path
            d="M45 33v5M45 66v5M26 52h5M59 52h5M31.5 38.5l3.5 3.5M55 62l3.5 3.5M31.5 65.5 35 62M55 42l3.5-3.5"
            stroke={INK}
            strokeWidth="2.5"
            strokeLinecap="round"
          />
          <circle cx="45" cy="52" r="11" fill="#ffd43b" stroke={INK} strokeWidth="2.5" />
          <path
            d="M40.5 54.5c3 2.6 6 2.6 9 0"
            fill="none"
            stroke={INK}
            strokeWidth="2"
            strokeLinecap="round"
          />
        </Sheet>
        <Sheet x={84} y={22} w={62} h={74} r={11} rotate={6}>
          <path d="M115 86V62" stroke="#2fb344" strokeWidth="4" strokeLinecap="round" />
          <path
            d="M115 76c-8-1-12-6-12-10 6 0 11 4 12 10Z"
            fill="#2fb344"
            stroke={INK}
            strokeWidth="2"
            strokeLinejoin="round"
          />
          {[0, 72, 144, 216, 288].map((a) => (
            <circle
              key={a}
              cx={115 + Math.cos(((a - 90) * Math.PI) / 180) * 9}
              cy={50 + Math.sin(((a - 90) * Math.PI) / 180) * 9}
              r="7"
              fill="#ff8cbc"
              stroke={INK}
              strokeWidth="2"
            />
          ))}
          <circle cx="115" cy="50" r="5.5" fill="#ffd43b" stroke={INK} strokeWidth="2" />
        </Sheet>
        {/* "Live" badge between them. */}
        <rect x="64" y="8" width="32" height="16" rx="8" fill={SHADOW} transform="translate(2 3)" />
        <rect
          x="64"
          y="8"
          width="32"
          height="16"
          rx="8"
          fill="#2fb344"
          stroke={INK}
          strokeWidth="2"
        />
        <circle cx="72.5" cy="16" r="3" fill="#fff" />
        <path d="M79 16h10" stroke="#fff" strokeWidth="3" strokeLinecap="round" />
      </svg>
    );
  return (
    <svg viewBox="0 0 160 112" className={common} aria-hidden>
      {/* Three canvases fanned out, and the turn timer in front. */}
      <Sheet x={12} y={22} w={46} h={58} r={9} rotate={-10}>
        <Squiggle d="M22 60c6-12 14-14 20-6" color="#ff7a3d" width={5} />
      </Sheet>
      <Sheet x={102} y={22} w={46} h={58} r={9} rotate={10}>
        <Squiggle d="M112 58c6-12 12-2 20-10" color="#d6409f" width={5} />
      </Sheet>
      <Sheet x={57} y={12} w={46} h={58} r={9}>
        <Squiggle d="M68 44c5-10 14-10 20 0" color="#3b8ef0" width={5} />
      </Sheet>
      <circle cx="83" cy="89" r="17" fill={SHADOW} />
      <rect
        x="75"
        y="61"
        width="10"
        height="7"
        rx="2"
        fill="#ffd43b"
        stroke={INK}
        strokeWidth="2.2"
      />
      <circle cx="80" cy="86" r="17" fill="#ffd43b" stroke={INK} strokeWidth="2.5" />
      <circle cx="80" cy="86" r="11.5" fill="#fff" stroke={INK} strokeWidth="2" />
      <path d="M80 86v-7.5M80 86l5 3" stroke={INK} strokeWidth="2.5" strokeLinecap="round" />
    </svg>
  );
}

export const MODE_COPY: Record<
  RoomMode,
  {
    title: string;
    blurb: string;
    /** A soft tint for surfaces about this mode (illustration tiles, headers). */
    bg: string;
  }
> = {
  shared: {
    title: "Together",
    blurb: "One canvas. Everyone draws on it at the same time.",
    bg: "bg-sky/20",
  },
  "side-by-side": {
    title: "Side by side",
    blurb: "Everyone gets their own canvas and watches the others draw live.",
    bg: "bg-grass/20",
  },
  relay: {
    title: "Relay game",
    blurb: "One canvas each. When the timer rings, canvases swap and you add to a friend's.",
    bg: "bg-bubblegum/20",
  },
};
