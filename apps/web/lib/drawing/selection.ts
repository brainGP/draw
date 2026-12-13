/**
 * The select tool's geometry: the frame around a selection, its handles, and how dragging
 * one turns into a transform. Pure functions (no DOM, no engine), so they're unit-tested.
 *
 * Coordinates: `base` is the selection's bounds on the canvas before any change (canvas px);
 * `m` maps the canvas onto itself (what the selection has been moved, scaled and turned by
 * so far); `view` maps canvas px to view px (the camera).
 */

export type Affine = [number, number, number, number, number, number];
export type Pt = { x: number; y: number };
export type Rect = { x: number; y: number; w: number; h: number };

export type HandleId = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w" | "rotate";
export type Handle = { id: HandleId; x: number; y: number };
export type DragKind = HandleId | "move";

export const IDENTITY: Affine = [1, 0, 0, 1, 0, 0];

export function mul(a: Affine, b: Affine): Affine {
  return [
    a[0] * b[0] + a[2] * b[1],
    a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3],
    a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4],
    a[1] * b[4] + a[3] * b[5] + a[5],
  ];
}

export function inv(m: Affine): Affine {
  const [a, b, c, d, e, f] = m;
  const det = a * d - b * c || 1e-12;
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
}

export const ap = (m: Affine, p: Pt): Pt => ({
  x: m[0] * p.x + m[2] * p.y + m[4],
  y: m[1] * p.x + m[3] * p.y + m[5],
});

export const translate = (x: number, y: number): Affine => [1, 0, 0, 1, x, y];
const scaleAbout = (c: Pt, sx: number, sy: number): Affine =>
  mul(translate(c.x, c.y), mul([sx, 0, 0, sy, 0, 0], translate(-c.x, -c.y)));
export const rotateAbout = (c: Pt, deg: number): Affine => {
  const r = (deg * Math.PI) / 180;
  const cos = Math.cos(r);
  const sin = Math.sin(r);
  return mul(translate(c.x, c.y), mul([cos, sin, -sin, cos, 0, 0], translate(-c.x, -c.y)));
};

/** Where each handle sits on the untransformed frame (fractions of its width and height). */
const UV: Record<Exclude<HandleId, "rotate">, [number, number]> = {
  nw: [0, 0],
  n: [0.5, 0],
  ne: [1, 0],
  e: [1, 0.5],
  se: [1, 1],
  s: [0.5, 1],
  sw: [0, 1],
  w: [0, 0.5],
};
const OPPOSITE: Record<Exclude<HandleId, "rotate">, Exclude<HandleId, "rotate">> = {
  nw: "se",
  n: "s",
  ne: "sw",
  e: "w",
  se: "nw",
  s: "n",
  sw: "ne",
  w: "e",
};

const at = (base: Rect, id: Exclude<HandleId, "rotate">): Pt => ({
  x: base.x + UV[id][0] * base.w,
  y: base.y + UV[id][1] * base.h,
});

export const centerOf = (base: Rect): Pt => ({ x: base.x + base.w / 2, y: base.y + base.h / 2 });

/** The frame's corners in view px: nw, ne, se, sw. */
export function frameInView(base: Rect, m: Affine, view: Affine): Pt[] {
  const vm = mul(view, m);
  return (["nw", "ne", "se", "sw"] as const).map((id) => ap(vm, at(base, id)));
}

/** Distance (view px) from the frame's top edge to the rotate handle. */
export const ROTATE_OFFSET = 28;

/**
 * Handles in view px. Edge handles are left out when the frame is too small on screen to
 * grab them apart from the corners.
 */
export function handlesInView(base: Rect, m: Affine, view: Affine): Handle[] {
  const vm = mul(view, m);
  const out: Handle[] = [];
  const [nw, ne, , sw] = frameInView(base, m, view);
  // Edge handles only when the frame is roomy both ways: on a thin frame they'd sit on top
  // of the corners or of the inside (where a press should move it).
  const roomy =
    Math.hypot(ne.x - nw.x, ne.y - nw.y) > 56 && Math.hypot(sw.x - nw.x, sw.y - nw.y) > 56;
  for (const id of Object.keys(UV) as Exclude<HandleId, "rotate">[]) {
    if (id.length === 1 && !roomy) continue;
    out.push({ id, ...ap(vm, at(base, id)) });
  }
  // Rotate: above the middle of the top edge, away from the frame's centre.
  const top = ap(vm, at(base, "n"));
  const c = ap(vm, centerOf(base));
  let dx = top.x - c.x;
  let dy = top.y - c.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) {
    dx = 0;
    dy = -1;
  } else {
    dx /= len;
    dy /= len;
  }
  out.push({ id: "rotate", x: top.x + dx * ROTATE_OFFSET, y: top.y + dy * ROTATE_OFFSET });
  return out;
}

/** The handle under a view point (within `radius` px), or null. */
export function hitHandle(handles: Handle[], p: Pt, radius = 12): HandleId | null {
  let best: HandleId | null = null;
  let bestD = radius;
  for (const h of handles) {
    const d = Math.hypot(h.x - p.x, h.y - p.y);
    if (d <= bestD) {
      best = h.id;
      bestD = d;
    }
  }
  return best;
}

/** Is a view point inside the transformed frame? */
export function insideFrame(base: Rect, m: Affine, view: Affine, p: Pt): boolean {
  const local = ap(inv(mul(view, m)), p);
  return (
    local.x >= base.x &&
    local.x <= base.x + base.w &&
    local.y >= base.y &&
    local.y <= base.y + base.h
  );
}

const MIN_SCALE = 0.01;
const keepSign = (v: number) => (Math.abs(v) < MIN_SCALE ? (v < 0 ? -MIN_SCALE : MIN_SCALE) : v);

/**
 * The transform after dragging `kind` from `start` to `now` (canvas px), starting from `m0`.
 * - move: follows the pointer;
 * - corners scale about the opposite corner, keeping the proportions (`free`: each axis);
 * - edges scale one axis about the opposite edge;
 * - rotate turns about the frame's centre (`snap`: in 15° steps of the total turn).
 */
export function dragTransform(
  kind: DragKind,
  base: Rect,
  m0: Affine,
  start: Pt,
  now: Pt,
  opts: { free?: boolean; snap?: boolean } = {},
): Affine {
  if (kind === "move") return mul(translate(now.x - start.x, now.y - start.y), m0);
  if (kind === "rotate") {
    const c = ap(m0, centerOf(base));
    const a0 = Math.atan2(start.y - c.y, start.x - c.x);
    const a1 = Math.atan2(now.y - c.y, now.x - c.x);
    let delta = ((a1 - a0) * 180) / Math.PI;
    if (opts.snap) {
      const current = (Math.atan2(m0[1], m0[0]) * 180) / Math.PI;
      delta = Math.round((current + delta) / 15) * 15 - current;
    }
    return mul(rotateAbout(c, delta), m0);
  }
  // Scaling happens in the selection's own (untransformed) space, so it follows the frame
  // however it has been turned.
  const back = inv(m0);
  const p = ap(back, now);
  const p0 = ap(back, start);
  const anchor = at(base, OPPOSITE[kind]);
  const handle = at(base, kind);
  const corner = kind.length === 2;
  const hx = handle.x - anchor.x;
  const hy = handle.y - anchor.y;
  // Where the grab point was relative to the handle, so the handle doesn't jump to the pointer.
  const ox = p0.x - handle.x;
  const oy = p0.y - handle.y;
  let sx = hx === 0 ? 1 : (p.x - ox - anchor.x) / hx;
  let sy = hy === 0 ? 1 : (p.y - oy - anchor.y) / hy;
  if (corner && !opts.free) {
    // Proportional: project onto the diagonal.
    const dx = p.x - ox - anchor.x;
    const dy = p.y - oy - anchor.y;
    const s = (dx * hx + dy * hy) / (hx * hx + hy * hy || 1);
    sx = sy = s;
  }
  if (kind === "n" || kind === "s") sx = 1;
  if (kind === "e" || kind === "w") sy = 1;
  return mul(m0, scaleAbout(anchor, keepSign(sx), keepSign(sy)));
}

/** Flips the selection in its own space, about its centre. */
export function flip(base: Rect, m: Affine, axis: "h" | "v"): Affine {
  const c = centerOf(base);
  return mul(m, scaleAbout(c, axis === "h" ? -1 : 1, axis === "v" ? -1 : 1));
}

/** Turns the selection about its centre on the canvas. */
export function turn(base: Rect, m: Affine, deg: number): Affine {
  return mul(rotateAbout(ap(m, centerOf(base)), deg), m);
}

/** The canvas rectangle spanned by two points (a marquee). */
export function rectFrom(a: Pt, b: Pt): Rect {
  return {
    x: Math.min(a.x, b.x),
    y: Math.min(a.y, b.y),
    w: Math.abs(b.x - a.x),
    h: Math.abs(b.y - a.y),
  };
}

export const isIdentity = (m: Affine, eps = 1e-9) =>
  m.every((v, i) => Math.abs(v - IDENTITY[i]) < eps);

/** CSS cursor for a handle, given how the frame is turned on screen (degrees). */
export function handleCursor(id: DragKind, turnDeg: number): string {
  if (id === "move") return "move";
  if (id === "rotate") return "grab";
  const base = { n: 0, ne: 45, e: 90, se: 135, s: 180, sw: 225, w: 270, nw: 315 }[id];
  const a = (((base + turnDeg) % 180) + 180) % 180;
  const cursors = ["ns-resize", "nesw-resize", "ew-resize", "nwse-resize"];
  return cursors[Math.round(a / 45) % 4];
}
