import type { ReactNode } from "react";
import type { RoomMode } from "@/lib/rooms/constants";
import { cn } from "@/lib/utils";

/*
 * Mode illustrations in the app's own language: paper with a soft shadow and no outline,
 * real tapered brush strokes, and people shown as live multiplayer cursors with a name tag
 * (the thing you actually see when friends draw with you). Decorative: the mode's name and
 * description always sit next to them.
 */

type Pt = [number, number];

const C = {
  blue: "#2f6bff",
  pink: "#ff4f8b",
  amber: "#ffb020",
  green: "#1fa463",
  violet: "#7c4dff",
  orange: "#ff6a3d",
  teal: "#13a3b5",
  ink: "#16161c",
  rule: "#d9d9e3",
};

/**
 * A brush stroke through `pts` (Catmull–Rom), as a filled outline: `w` wide in the middle,
 * tapering to fine points at both ends, like a pen line with pressure.
 */
function strokePath(pts: Pt[], w: number, taper = 1): string {
  const P = [pts[0], ...pts, pts[pts.length - 1]];
  const out: { x: number; y: number; nx: number; ny: number }[] = [];
  const N = 14;
  for (let k = 1; k < P.length - 2; k++) {
    const [p0, p1, p2, p3] = [P[k - 1], P[k], P[k + 1], P[k + 2]];
    for (let i = k === 1 ? 0 : 1; i <= N; i++) {
      const t = i / N;
      const t2 = t * t;
      const t3 = t2 * t;
      const f = (a: number, b: number, c: number, d: number) =>
        0.5 *
        (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (3 * b - a - 3 * c + d) * t3);
      const df = (a: number, b: number, c: number, d: number) =>
        0.5 * (c - a + 2 * (2 * a - 5 * b + 4 * c - d) * t + 3 * (3 * b - a - 3 * c + d) * t2);
      const dx = df(p0[0], p1[0], p2[0], p3[0]);
      const dy = df(p0[1], p1[1], p2[1], p3[1]);
      const len = Math.hypot(dx, dy) || 1;
      out.push({
        x: f(p0[0], p1[0], p2[0], p3[0]),
        y: f(p0[1], p1[1], p2[1], p3[1]),
        nx: -dy / len,
        ny: dx / len,
      });
    }
  }
  const last = out.length - 1;
  const side = (sign: number) =>
    out.map((p, i) => {
      const s = Math.sin((Math.PI * i) / last);
      const half = (w / 2) * (1 - taper + taper * (0.14 + 0.86 * s ** 0.6));
      return `${(p.x + sign * p.nx * half).toFixed(2)} ${(p.y + sign * p.ny * half).toFixed(2)}`;
    });
  return `M${side(1).join(" L")} L${side(-1).reverse().join(" L")} Z`;
}

function Stroke({
  pts,
  w,
  color,
  opacity,
}: {
  pts: Pt[];
  w: number;
  color: string;
  opacity?: number;
}) {
  return <path d={strokePath(pts, w)} fill={color} opacity={opacity} />;
}

/** A sheet of paper: white, rounded a little, lifted by a soft two-step shadow. */
function Paper({
  x,
  y,
  w,
  h,
  rotate = 0,
  children,
}: {
  x: number;
  y: number;
  w: number;
  h: number;
  rotate?: number;
  children?: ReactNode;
}) {
  return (
    <g transform={`rotate(${rotate} ${x + w / 2} ${y + h / 2})`}>
      <rect x={x - 1} y={y + 3} width={w + 2} height={h + 2} rx="7" fill="#16161c" opacity="0.05" />
      <rect x={x} y={y + 1.5} width={w} height={h} rx="6" fill="#16161c" opacity="0.07" />
      <rect x={x} y={y} width={w} height={h} rx="6" fill="#fff" />
      {children}
    </g>
  );
}

/** A friend's live cursor: a pointer whose tip is at (x, y), and a coloured name tag. */
function Cursor({ x, y, color, tag = 16 }: { x: number; y: number; color: string; tag?: number }) {
  return (
    <g transform={`translate(${x} ${y})`}>
      <path
        d="M0 0 L0 13.5 L3.6 10.2 L6.4 16 L8.8 14.9 L6.1 9.3 L11 9.1 Z"
        fill={color}
        stroke="#fff"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
      <rect x="8.5" y="14" width={tag} height="7.5" rx="3.75" fill={color} />
    </g>
  );
}

/** Lines of writing on a card: soft rounded bars. */
function Writing({
  x,
  y,
  widths,
  color = C.rule,
}: {
  x: number;
  y: number;
  widths: number[];
  color?: string;
}) {
  return (
    <g>
      {widths.map((w, i) => (
        <rect key={i} x={x} y={y + i * 7} width={w} height="3" rx="1.5" fill={color} />
      ))}
    </g>
  );
}

/** A thin curved arrow from `from` to `to`, bending towards `via`. */
function Arrow({ from, via, to, dashed }: { from: Pt; via: Pt; to: Pt; dashed?: boolean }) {
  const angle = (Math.atan2(to[1] - via[1], to[0] - via[0]) * 180) / Math.PI;
  return (
    <g
      fill="none"
      stroke={C.ink}
      strokeOpacity="0.55"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path
        d={`M${from[0]} ${from[1]}Q${via[0]} ${via[1]} ${to[0]} ${to[1]}`}
        strokeDasharray={dashed ? "3 4" : undefined}
      />
      <path
        d="M-4.5 -3.4 0 0-4.5 3.4"
        transform={`translate(${to[0]} ${to[1]}) rotate(${angle})`}
      />
    </g>
  );
}

/** A small five-pointed star centred on (x, y), `r` its outer radius. */
function StarMark({ x, y, r, on }: { x: number; y: number; r: number; on: boolean }) {
  const pts = Array.from({ length: 10 }, (_, i) => {
    const a = -Math.PI / 2 + (i * Math.PI) / 5;
    const rr = i % 2 ? r * 0.45 : r;
    return `${(x + Math.cos(a) * rr).toFixed(2)},${(y + Math.sin(a) * rr).toFixed(2)}`;
  }).join(" ");
  return <polygon points={pts} fill={on ? C.amber : "#16161c"} opacity={on ? 1 : 0.14} />;
}

/**
 * The two ways to settle an Impostor tie, in the same language as the mode stickers.
 * "vote": a ballot with a tick dropping into a ballot box. "draw": the drawing so far with
 * a fresh stroke being drawn by a cursor, and a round "again" arrow. Decorative.
 */
export function TieArt({ choice, className }: { choice: "vote" | "draw"; className?: string }) {
  const common = cn("h-auto w-full", className);
  if (choice === "vote")
    return (
      <svg viewBox="0 0 120 80" className={common} aria-hidden data-art="tie-vote">
        {/* The ballot, half in the slot (drawn first: the box hides its bottom). */}
        <Paper x={47} y={2} w={26} h={36} rotate={-6}>
          <Writing x={52} y={7} widths={[12, 8]} />
          <Stroke
            pts={[
              [52, 25],
              [56, 30],
              [66, 17],
            ]}
            w={4.6}
            color={C.pink}
          />
        </Paper>
        {/* Motion ticks: it's going in. */}
        <g stroke={C.ink} strokeOpacity="0.4" strokeWidth="1.6" strokeLinecap="round">
          <path d="M38 10 L41 15" />
          <path d="M34 20 L39 22" />
          <path d="M83 9 L80 14" />
        </g>
        {/* The box: the lid with its slot, then the front with a tick sticker. */}
        <rect x="22" y="34" width="76" height="10" rx="3.5" fill="#e4e5f0" />
        <rect x="43" y="37.4" width="34" height="3.4" rx="1.7" fill={C.ink} />
        <Paper x={26} y={43} w={68} h={34}>
          <rect x="26" y="43" width="68" height="4" fill="#16161c" opacity="0.06" />
          <circle cx="60" cy="61" r="8.5" fill={C.blue} />
          <path
            d="M56 61.2 L58.9 64.1 L64.4 58.2"
            fill="none"
            stroke="#fff"
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </Paper>
      </svg>
    );
  return (
    <svg viewBox="0 0 120 80" className={common} aria-hidden data-art="tie-draw">
      {/* The drawing so far, faded, and the new stroke being drawn over it. */}
      <Paper x={10} y={10} w={76} h={60} rotate={-3}>
        <Stroke
          pts={[
            [20, 50],
            [30, 34],
            [42, 46],
            [52, 30],
          ]}
          w={4}
          color={C.blue}
          opacity={0.3}
        />
        <Stroke
          pts={[
            [24, 60],
            [40, 56],
            [58, 60],
            [74, 54],
          ]}
          w={3.6}
          color={C.amber}
          opacity={0.35}
        />
        <Stroke
          pts={[
            [22, 26],
            [36, 20],
            [50, 40],
            [62, 44],
          ]}
          w={5.2}
          color={C.pink}
        />
      </Paper>
      <Cursor x={62} y={43} color={C.green} />
      {/* Again: a round arrow in a dark badge. */}
      <g transform="translate(98 22)">
        <circle r="15" fill={C.ink} />
        <path
          d="M7 -1.5 A7.2 7.2 0 1 1 3.2 -6.4"
          fill="none"
          stroke="#fff"
          strokeWidth="2.6"
          strokeLinecap="round"
        />
        <path d="M0.4 -10.4 L5.6 -6.6 L0.6 -2.6 Z" fill="#fff" />
      </g>
    </svg>
  );
}

export function ModeArt({ mode, className }: { mode: RoomMode; className?: string }) {
  const common = cn("h-auto w-full", className);
  if (mode === "shared")
    // One sheet, two people's strokes crossing on it, each led by its live cursor.
    return (
      <svg viewBox="0 0 160 112" className={common} aria-hidden>
        <Paper x={24} y={14} w={108} h={82} rotate={-2}>
          <Stroke
            pts={[
              [38, 78],
              [52, 52],
              [72, 60],
              [92, 40],
              [108, 30],
            ]}
            w={7}
            color={C.blue}
          />
          <Stroke
            pts={[
              [40, 38],
              [60, 56],
              [84, 70],
              [106, 64],
              [118, 54],
            ]}
            w={6}
            color={C.pink}
          />
          <circle cx="68" cy="34" r="5" fill={C.amber} />
        </Paper>
        <Cursor x={107} y={29} color={C.blue} />
        <Cursor x={117} y={53} color={C.pink} tag={13} />
      </svg>
    );
  if (mode === "side-by-side")
    // A sheet each, each with its own drawing and cursor; a live signal between them.
    return (
      <svg viewBox="0 0 160 112" className={common} aria-hidden>
        <Paper x={10} y={24} w={64} h={76} rotate={-3}>
          <circle cx="52" cy="46" r="8" fill={C.amber} />
          <Stroke
            pts={[
              [16, 82],
              [30, 66],
              [44, 74],
              [58, 62],
              [70, 70],
            ]}
            w={5.5}
            color={C.green}
          />
          <Stroke
            pts={[
              [20, 90],
              [40, 84],
              [64, 88],
            ]}
            w={3.5}
            color={C.teal}
          />
        </Paper>
        <Paper x={86} y={24} w={64} h={76} rotate={3}>
          <Stroke
            pts={[
              [118, 92],
              [117, 72],
              [120, 50],
              [126, 36],
            ]}
            w={3.5}
            color={C.green}
          />
          <Stroke
            pts={[
              [118, 70],
              [106, 62],
              [100, 50],
            ]}
            w={7}
            color={C.violet}
          />
          <Stroke
            pts={[
              [120, 56],
              [132, 50],
              [140, 40],
            ]}
            w={7}
            color={C.pink}
          />
        </Paper>
        <Cursor x={60} y={62} color={C.green} />
        <Cursor x={139} y={40} color={C.violet} tag={13} />
        {/* Live: you see each other draw. */}
        <circle cx="80" cy="15" r="9" fill={C.orange} opacity="0.14" />
        <circle cx="80" cy="15" r="5.5" fill={C.orange} opacity="0.22" />
        <circle cx="80" cy="15" r="3" fill={C.orange} />
      </svg>
    );
  if (mode === "relay")
    // Canvases pass along on the timer, collecting a little more from each friend.
    return (
      <svg viewBox="0 0 160 112" className={common} aria-hidden>
        <Paper x={10} y={40} w={42} h={52} rotate={-5}>
          <Stroke
            pts={[
              [18, 80],
              [28, 66],
              [40, 72],
            ]}
            w={5}
            color={C.blue}
          />
        </Paper>
        <Paper x={59} y={34} w={42} h={52}>
          <Stroke
            pts={[
              [66, 74],
              [76, 60],
              [88, 66],
            ]}
            w={5}
            color={C.blue}
          />
          <Stroke
            pts={[
              [68, 48],
              [80, 52],
              [94, 44],
            ]}
            w={5}
            color={C.pink}
          />
        </Paper>
        <Paper x={108} y={40} w={42} h={52} rotate={5}>
          <Stroke
            pts={[
              [115, 80],
              [125, 66],
              [137, 72],
            ]}
            w={5}
            color={C.blue}
          />
          <Stroke
            pts={[
              [117, 54],
              [129, 58],
              [143, 50],
            ]}
            w={5}
            color={C.pink}
          />
          <circle cx="132" cy="70" r="4.5" fill={C.amber} />
        </Paper>
        <Arrow from={[34, 100]} via={[56, 110]} to={[70, 96]} dashed />
        <Arrow from={[90, 96]} via={[106, 110]} to={[126, 100]} dashed />
        {/* The turn timer, most of the way round. */}
        <rect x="77.5" y="3" width="5" height="3.2" rx="1.2" fill={C.ink} opacity="0.55" />
        <circle
          cx="80"
          cy="17"
          r="9"
          fill="none"
          stroke="#16161c"
          strokeOpacity="0.1"
          strokeWidth="3"
        />
        <path
          d="M80 8a9 9 0 1 1-8.56 6.22"
          fill="none"
          stroke={C.orange}
          strokeWidth="3"
          strokeLinecap="round"
        />
      </svg>
    );
  if (mode === "battle")
    // The same theme drawn two ways; rated; the winner gets the crown.
    return (
      <svg viewBox="0 0 160 112" className={common} aria-hidden>
        <Paper x={12} y={28} w={60} h={64} rotate={-4}>
          <circle cx="54" cy="44" r="6" fill={C.amber} />
          <Stroke
            pts={[
              [18, 82],
              [32, 56],
              [44, 70],
              [56, 52],
              [68, 82],
            ]}
            w={5.5}
            color={C.blue}
          />
        </Paper>
        <Paper x={88} y={28} w={60} h={64} rotate={4}>
          <circle cx="102" cy="46" r="6" fill={C.pink} opacity="0.85" />
          <Stroke
            pts={[
              [94, 84],
              [110, 60],
              [122, 78],
              [132, 64],
              [144, 84],
            ]}
            w={5.5}
            color={C.violet}
          />
        </Paper>
        {/* The crown over the winner. */}
        <path d="M30 20 L33 10 L39 16 L43 7 L47 16 L53 10 L56 20 Z" fill={C.amber} />
        <rect x="30" y="21" width="26" height="3" rx="1.5" fill={C.amber} />
        {[0, 1, 2, 3, 4].map((i) => (
          <StarMark key={`a${i}`} x={26 + i * 8} y={102} r={3.4} on />
        ))}
        {[0, 1, 2, 3, 4].map((i) => (
          <StarMark key={`b${i}`} x={102 + i * 8} y={102} r={3.4} on={i < 3} />
        ))}
      </svg>
    );
  if (mode === "impostor")
    // Everyone's strokes follow the word, except one. A lasso and a cursor find it.
    return (
      <svg viewBox="0 0 160 112" className={common} aria-hidden>
        <Paper x={18} y={14} w={110} h={84} rotate={-2}>
          <Stroke
            pts={[
              [30, 82],
              [48, 70],
              [66, 80],
              [86, 68],
            ]}
            w={5}
            color={C.blue}
          />
          <Stroke
            pts={[
              [32, 64],
              [50, 52],
              [68, 62],
              [88, 50],
            ]}
            w={5}
            color={C.teal}
          />
          <Stroke
            pts={[
              [34, 46],
              [52, 34],
              [70, 44],
              [90, 32],
            ]}
            w={5}
            color={C.blue}
            opacity={0.75}
          />
          {/* The one that doesn't belong. */}
          <Stroke
            pts={[
              [96, 76],
              [104, 60],
              [100, 52],
              [112, 40],
            ]}
            w={6}
            color={C.orange}
          />
        </Paper>
        <ellipse
          cx="104"
          cy="58"
          rx="15"
          ry="25"
          transform="rotate(20 104 58)"
          fill="none"
          stroke={C.violet}
          strokeWidth="1.8"
          strokeDasharray="4 3.5"
          strokeLinecap="round"
        />
        <Cursor x={124} y={70} color={C.violet} />
      </svg>
    );
  if (mode === "telephone")
    // A sentence, a drawing of it, a guess at the drawing: passed along.
    return (
      <svg viewBox="0 0 160 112" className={common} aria-hidden>
        <Paper x={6} y={38} w={44} h={54} rotate={-4}>
          <path
            d="M14 50c0-3 2-5 4-5v2.4c-1 0-1.7 1-1.7 2.4H18V54h-4Zm6.5 0c0-3 2-5 4-5v2.4c-1 0-1.7 1-1.7 2.4h1.7V54h-4Z"
            fill={C.violet}
          />
          <Writing x={14} y={60} widths={[28, 24, 16]} />
        </Paper>
        <Paper x={58} y={32} w={44} h={54}>
          <circle cx="90" cy="46" r="5" fill={C.amber} />
          <Stroke
            pts={[
              [64, 70],
              [72, 62],
              [80, 70],
              [88, 62],
              [96, 70],
            ]}
            w={4.5}
            color={C.blue}
          />
          <Stroke
            pts={[
              [66, 78],
              [80, 74],
              [94, 78],
            ]}
            w={3.5}
            color={C.teal}
          />
        </Paper>
        <Paper x={110} y={38} w={44} h={54} rotate={4}>
          <Writing x={118} y={52} widths={[26, 20]} color="#c9c3f5" />
          <circle cx="132" cy="76" r="7" fill={C.pink} />
          <path
            d="M129.6 74.2c0-1.5 1.1-2.4 2.5-2.4s2.5.9 2.5 2.2c0 1.8-2.5 1.9-2.5 3.6M132.1 80.3h.01"
            fill="none"
            stroke="#fff"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
        </Paper>
        <Arrow from={[30, 32]} via={[44, 14]} to={[64, 24]} />
        <Arrow from={[96, 24]} via={[116, 14]} to={[130, 32]} />
      </svg>
    );
  return (
    <svg viewBox="0 0 160 112" className={common} aria-hidden>
      <Paper x={24} y={14} w={108} h={82} />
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
