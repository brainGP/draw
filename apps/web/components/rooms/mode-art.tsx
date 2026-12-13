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

/** A curved arrow from `from` to `to`, bending towards `via`, with its head at `to`. */
function Arrow({
  from,
  via,
  to,
}: {
  from: [number, number];
  via: [number, number];
  to: [number, number];
}) {
  const angle = (Math.atan2(to[1] - via[1], to[0] - via[0]) * 180) / Math.PI;
  return (
    <g fill="none" stroke={INK} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
      <path d={`M${from[0]} ${from[1]}Q${via[0]} ${via[1]} ${to[0]} ${to[1]}`} />
      <path d="M-6 -4.5 0 0-6 4.5" transform={`translate(${to[0]} ${to[1]}) rotate(${angle})`} />
    </g>
  );
}

/** A friend: a round avatar with their initial, like the avatars in rooms. */
function Avatar({ x, y, color, letter }: { x: number; y: number; color: string; letter: string }) {
  return (
    <g>
      <circle cx={x + 1.5} cy={y + 2} r="8.5" fill={SHADOW} />
      <circle cx={x} cy={y} r="8.5" fill={color} stroke={INK} strokeWidth="2" />
      <text
        x={x}
        y={y + 3.4}
        textAnchor="middle"
        fontSize="10"
        fontWeight="800"
        fontFamily="system-ui, sans-serif"
        fill={INK}
      >
        {letter}
      </text>
    </g>
  );
}

/** A little cat: neat and filled, or a wobbly outline (someone else's take on it). */
function Cat({
  x,
  y,
  color,
  wobbly = false,
}: {
  x: number;
  y: number;
  color: string;
  wobbly?: boolean;
}) {
  const fill = wobbly ? "#fff" : color;
  const line = wobbly ? color : INK;
  return (
    <g
      transform={`translate(${x} ${y}) rotate(${wobbly ? 8 : 0})`}
      strokeLinejoin="round"
      strokeLinecap="round"
    >
      <path d="M-10 -3-9-17-1-10ZM10 -3 9 -17 1 -10Z" fill={fill} stroke={line} strokeWidth="2.5" />
      <path
        d={
          wobbly
            ? "M-11 1c0-8 6-12 12-11s10 5 10 11-5 10-11 10-11-3-11-10Z"
            : "M-11 0a11 10 0 1 0 22 0a11 10 0 1 0-22 0"
        }
        fill={fill}
        stroke={line}
        strokeWidth="2.5"
      />
      <path d="M-4.5 -1h.01M4.5 -1h.01" stroke={INK} strokeWidth="3.5" />
      <path d="M-1.5 3.5h3L0 5.5Z" fill={INK} stroke={INK} strokeWidth="1.2" />
      <path d="M-16 2h7M-16 7l7-2M16 2H9M16 7l-7-2" stroke={line} strokeWidth="1.6" fill="none" />
    </g>
  );
}

/** A five-pointed star centred on (x, y). */
function Star({
  x,
  y,
  k = 1,
  fill = "#ffd43b",
}: {
  x: number;
  y: number;
  k?: number;
  fill?: string;
}) {
  return (
    <path
      transform={`translate(${x} ${y}) scale(${k}) translate(-8 -8)`}
      d="m8 0 2.4 5 5.6.8-4 3.9.9 5.5L8 12.6 3.1 15.2l.9-5.5-4-3.9L5.6 5Z"
      fill={fill}
      stroke={INK}
      strokeWidth="2"
      strokeLinejoin="round"
    />
  );
}

/** A round badge with a white symbol: "?" or "!". */
function Badge({ x, y, color, sign }: { x: number; y: number; color: string; sign: "?" | "!" }) {
  return (
    <g>
      <circle cx={x + 1.5} cy={y + 2} r="10" fill={SHADOW} />
      <circle cx={x} cy={y} r="10" fill={color} stroke={INK} strokeWidth="2.2" />
      {sign === "!" ? (
        <path
          d={`M${x} ${y - 5}v5.5M${x} ${y + 5}h.01`}
          stroke="#fff"
          strokeWidth="3"
          strokeLinecap="round"
        />
      ) : (
        <path
          d={`M${x - 3.4} ${y - 2.6}c0-2.4 1.6-3.8 3.6-3.8s3.6 1.3 3.6 3.2c0 2.6-3.6 2.8-3.6 5.4M${x + 0.2} ${y + 6}h.01`}
          fill="none"
          stroke="#fff"
          strokeWidth="2.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
    </g>
  );
}

/**
 * Sticker illustrations of the ways to draw together and the party games (decorative: the
 * mode's name and description always sit next to them). Each one shows what happens:
 * - Together: one canvas, two friends' pencils on it at once.
 * - Side by side: a canvas each, and an eye between them (you watch each other live).
 * - Relay: a canvas each, the timer, and arrows passing the canvases on.
 * - Draw Battle: the same theme (a cat) drawn two ways, judged with stars and a trophy.
 * - Impostor: a shared drawing with one stroke that doesn't belong, under a magnifier.
 * - Telephone: a sentence, then a drawing of it, then a guess, linked by arrows.
 */
export function ModeArt({ mode, className }: { mode: RoomMode; className?: string }) {
  const common = cn("h-auto w-full", className);
  if (mode === "shared")
    return (
      <svg viewBox="0 0 160 112" className={common} aria-hidden>
        <Sheet x={20} y={16} w={100} h={78} r={12} rotate={-3}>
          <Squiggle d="M34 72c10-24 22-30 34-16s22 6 30-12" color="#3b8ef0" />
          <Squiggle d="M36 40c16 4 30 26 62 22" color="#f2558e" />
          <Star x={68} y={30} k={0.9} />
        </Sheet>
        {/* Two friends, each holding a pencil on the same canvas. */}
        <Pencil x={108} y={42} color="#3b8ef0" rotate={-30} />
        <Pencil x={106} y={66} color="#f2558e" rotate={26} />
        <Avatar x={146} y={22} color="#59acff" letter="A" />
        <Avatar x={145} y={84} color="#ff8cbc" letter="B" />
      </svg>
    );
  if (mode === "side-by-side")
    return (
      <svg viewBox="0 0 160 112" className={common} aria-hidden>
        <Sheet x={12} y={24} w={62} h={72} r={11} rotate={-6}>
          <path
            d="M43 35v5M43 68v5M24 54h5M57 54h5M29.5 40.5l3.5 3.5M53 64l3.5 3.5M29.5 67.5 33 64M53 44l3.5-3.5"
            stroke={INK}
            strokeWidth="2.5"
            strokeLinecap="round"
          />
          <circle cx="43" cy="54" r="11" fill="#ffd43b" stroke={INK} strokeWidth="2.5" />
          <path
            d="M38.5 56.5c3 2.6 6 2.6 9 0"
            fill="none"
            stroke={INK}
            strokeWidth="2"
            strokeLinecap="round"
          />
        </Sheet>
        <Sheet x={86} y={24} w={62} h={72} r={11} rotate={6}>
          <path d="M117 86V64" stroke="#2fb344" strokeWidth="4" strokeLinecap="round" />
          <path
            d="M117 78c-8-1-12-6-12-10 6 0 11 4 12 10Z"
            fill="#2fb344"
            stroke={INK}
            strokeWidth="2"
            strokeLinejoin="round"
          />
          {[0, 72, 144, 216, 288].map((a) => (
            <circle
              key={a}
              cx={117 + Math.cos(((a - 90) * Math.PI) / 180) * 9}
              cy={52 + Math.sin(((a - 90) * Math.PI) / 180) * 9}
              r="7"
              fill="#ff8cbc"
              stroke={INK}
              strokeWidth="2"
            />
          ))}
          <circle cx="117" cy="52" r="5.5" fill="#ffd43b" stroke={INK} strokeWidth="2" />
        </Sheet>
        {/* Whose canvas is whose. */}
        <Avatar x={16} y={26} color="#59acff" letter="A" />
        <Avatar x={144} y={26} color="#ff8cbc" letter="B" />
        {/* An eye between them: you watch each other draw, live. */}
        <circle cx="81.5" cy="20" r="13" fill={SHADOW} />
        <circle cx="80" cy="18" r="13" fill="#2fb344" stroke={INK} strokeWidth="2.2" />
        <path
          d="M70 18c5.5-6.5 14.5-6.5 20 0-5.5 6.5-14.5 6.5-20 0Z"
          fill="#fff"
          stroke={INK}
          strokeWidth="2"
          strokeLinejoin="round"
        />
        <circle cx="80" cy="18" r="3" fill={INK} />
      </svg>
    );
  if (mode === "battle")
    return (
      <svg viewBox="0 0 160 112" className={common} aria-hidden>
        {/* The same theme (a cat), drawn two different ways. */}
        <Sheet x={8} y={28} w={54} h={64} r={10} rotate={-8}>
          <Cat x={35} y={62} color="#ff8cbc" />
        </Sheet>
        <Sheet x={98} y={28} w={54} h={64} r={10} rotate={8}>
          <Cat x={125} y={62} color="#3b8ef0" wobbly />
        </Sheet>
        {/* Rated with stars; the best one wins the trophy. */}
        <rect x="68" y="71" width="24" height="9" rx="3" fill={SHADOW} transform="translate(2 3)" />
        <path
          d="M68 34h-6c0 7 3 11 8 12M92 34h6c0 7-3 11-8 12"
          fill="none"
          stroke={INK}
          strokeWidth="2.5"
          strokeLinecap="round"
        />
        <path
          d="M68 30h24v12c0 9-5 15-12 15s-12-6-12-15Z"
          fill="#ffd43b"
          stroke={INK}
          strokeWidth="2.5"
          strokeLinejoin="round"
        />
        <path d="M80 57v14" stroke={INK} strokeWidth="3" />
        <rect
          x="68"
          y="71"
          width="24"
          height="9"
          rx="3"
          fill="#ffd43b"
          stroke={INK}
          strokeWidth="2.5"
        />
        <Star x={80} y={42} k={0.55} fill="#fff" />
        <Star x={80} y={14} />
        <Star x={61} y={21} k={0.7} />
        <Star x={99} y={21} k={0.7} />
      </svg>
    );
  if (mode === "impostor")
    return (
      <svg viewBox="0 0 160 112" className={common} aria-hidden>
        {/* A house drawn one stroke each... */}
        <Sheet x={12} y={16} w={100} h={80} r={12} rotate={-3}>
          <path
            d="M36 84V58h36v26"
            fill="none"
            stroke="#30a46c"
            strokeWidth="4.5"
            strokeLinejoin="round"
            strokeLinecap="round"
          />
          <Squiggle d="M30 60 54 38l24 22" color="#0091ff" width={4.5} />
          <path
            d="M49 84V72h10v12"
            fill="none"
            stroke="#ff7a3d"
            strokeWidth="4"
            strokeLinejoin="round"
            strokeLinecap="round"
          />
          {/* ...and one stroke that doesn't belong. */}
          <path
            d="M80 40l6-9 5 10 6-10 5 9"
            fill="none"
            stroke="#e5484d"
            strokeWidth="4"
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        </Sheet>
        {/* Who drew that? A magnifier on the odd stroke. */}
        <path d="M103 49 121 69" stroke={INK} strokeWidth="11" strokeLinecap="round" />
        <path d="M103 49 121 69" stroke="#8e4ec6" strokeWidth="6" strokeLinecap="round" />
        <circle cx="92.5" cy="38.5" r="16" fill={SHADOW} />
        <circle
          cx="91"
          cy="36"
          r="16"
          fill="rgba(255,255,255,0.35)"
          stroke={INK}
          strokeWidth="3.2"
        />
        <path
          d="M81 29a12 12 0 0 1 8-5"
          fill="none"
          stroke="#fff"
          strokeWidth="2.5"
          strokeLinecap="round"
        />
        <Badge x={136} y={22} color="#e5484d" sign="?" />
      </svg>
    );
  if (mode === "telephone")
    return (
      <svg viewBox="0 0 160 112" className={common} aria-hidden>
        {/* A sentence... */}
        <Sheet x={6} y={40} w={46} h={54} r={9} rotate={-6}>
          {[54, 64, 74].map((y, i) => (
            <path
              key={y}
              d={`M15 ${y}h${i === 2 ? 16 : 28}`}
              stroke={INK}
              strokeWidth="3"
              strokeLinecap="round"
            />
          ))}
        </Sheet>
        {/* ...is drawn by the next friend... */}
        <Sheet x={57} y={34} w={46} h={54} r={9}>
          <Cat x={80} y={64} color="#ffd43b" />
        </Sheet>
        {/* ...and the one after guesses what it was. */}
        <Sheet x={108} y={40} w={46} h={54} r={9} rotate={6}>
          {[60, 70].map((y, i) => (
            <path
              key={y}
              d={`M117 ${y}h${i === 1 ? 16 : 28}`}
              stroke="#8e4ec6"
              strokeWidth="3"
              strokeLinecap="round"
            />
          ))}
        </Sheet>
        <Badge x={148} y={40} color="#e5484d" sign="?" />
        <Arrow from={[30, 34]} via={[44, 10]} to={[66, 22]} />
        <Arrow from={[94, 22]} via={[116, 10]} to={[128, 32]} />
      </svg>
    );
  return (
    <svg viewBox="0 0 160 112" className={common} aria-hidden>
      {/* A canvas each, everyone adding to everyone's... */}
      <Sheet x={8} y={34} w={44} h={52} r={9} rotate={-8}>
        <Squiggle d="M17 74c5-12 12-14 18-6" color="#ff7a3d" width={5} />
        <Squiggle d="M28 50c5-4 10-4 14 1" color="#3b8ef0" width={4} />
      </Sheet>
      <Sheet x={108} y={34} w={44} h={52} r={9} rotate={8}>
        <Squiggle d="M117 72c6-12 12-2 20-10" color="#d6409f" width={5} />
        <Squiggle d="M120 50c5 0 10 2 13 6" color="#ff7a3d" width={4} />
      </Sheet>
      <Sheet x={58} y={30} w={44} h={52} r={9}>
        <Squiggle d="M68 70c5-10 14-10 20 0" color="#3b8ef0" width={5} />
        <Squiggle d="M68 50c6 3 13 3 20-2" color="#d6409f" width={4} />
      </Sheet>
      {/* ...when the timer rings, the canvases pass on. */}
      <Arrow from={[34, 92]} via={[54, 110]} to={[72, 94]} />
      <Arrow from={[88, 94]} via={[106, 110]} to={[126, 92]} />
      <circle cx="81.5" cy="20" r="14" fill={SHADOW} />
      <rect
        x="75"
        y="1.5"
        width="10"
        height="6"
        rx="2"
        fill="#ffd43b"
        stroke={INK}
        strokeWidth="2.2"
      />
      <circle cx="80" cy="18" r="13" fill="#ffd43b" stroke={INK} strokeWidth="2.5" />
      <circle cx="80" cy="18" r="8.5" fill="#fff" stroke={INK} strokeWidth="2" />
      <path d="M80 18v-5.5M80 18l4 2.5" stroke={INK} strokeWidth="2.3" strokeLinecap="round" />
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
  battle: {
    title: "Draw Battle",
    blurb: "Everyone draws the same theme against the clock, then rates each other's drawings.",
    bg: "bg-sunshine/25",
  },
  impostor: {
    title: "Impostor",
    blurb: "One stroke each on a shared drawing. One of you doesn't know the word. Find them!",
    bg: "bg-tangerine/20",
  },
  telephone: {
    title: "Telephone",
    blurb:
      "Write a sentence, draw a friend's, guess another's drawing. Then watch it all go wrong.",
    bg: "bg-sky/25",
  },
};
