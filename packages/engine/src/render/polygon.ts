import type { DecodedImage } from "../raster/png";
import type { Affine, BBox, ShapeOp } from "../doc/types";
import { newId } from "../core/id";

/**
 * Filled polygons (the lasso fill): `shape` ops with `shape: "polygon"` and a `fill`, schema v1
 * (doc §4.3). Rendered on the CPU into a straight-alpha RGBA patch for any rectangle, then
 * drawn through the same patch path as `fill` blobs, both by the GPU renderer and by the CPU
 * reference, so live, replay and reference are byte-identical. Non-zero winding; anti-aliasing
 * ordinarily uses 4×4 supersampling when `aa`, one sample per pixel otherwise. Tiny convex
 * primitives use exact pixel-area coverage so geometry between sample centres remains visible.
 * Plain double arithmetic only: identical on every browser.
 */

export type PolygonSource = {
  kind: "polygon";
  opId: string;
  /** Vertices in canvas px: x0, y0, x1, y1, … */
  pts: Float64Array;
  color: number;
  opacity: number;
  aa: boolean;
  /** Integer bounding box (canvas px). */
  x: number;
  y: number;
  w: number;
  h: number;
};

/** Shape points are stored in 1/8 px. */
export const SHAPE_UNITS = 8;

const IDENTITY: Affine = [1, 0, 0, 1, 0, 0];

/** Canvas-space vertices of a polygon op (pts in 1/8 px through the local → canvas affine). */
export function polygonPoints(op: Pick<ShapeOp, "pts" | "m">): Float64Array {
  const [a, b, c, d, e, f] = op.m;
  const n = op.pts.length >> 1;
  const out = new Float64Array(n * 2);
  for (let i = 0; i < n; i++) {
    const x = op.pts[i * 2] / SHAPE_UNITS;
    const y = op.pts[i * 2 + 1] / SHAPE_UNITS;
    out[i * 2] = a * x + c * y + e;
    out[i * 2 + 1] = b * x + d * y + f;
  }
  return out;
}

export function polygonBBox(pts: Float64Array): BBox {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (let i = 0; i < pts.length; i += 2) {
    x0 = Math.min(x0, pts[i]);
    x1 = Math.max(x1, pts[i]);
    y0 = Math.min(y0, pts[i + 1]);
    y1 = Math.max(y1, pts[i + 1]);
  }
  if (!Number.isFinite(x0)) return [0, 0, 0, 0];
  const fx = Math.floor(x0);
  const fy = Math.floor(y0);
  return [fx, fy, Math.ceil(x1) - fx, Math.ceil(y1) - fy];
}

/**
 * A tiny convex primitive may fall between all 4×4 sample centres. Clip it against each
 * covered pixel to recover its actual area instead of making committed ink disappear.
 * Only the bounded geometry used by shape tools qualifies: at most a 26-vertex line
 * capsule in a 2×2-pixel box. Larger, concave, repeated-loop and holed paths keep the
 * existing nonzero-winding rasterizer. Exact coverage is used consistently across tiles, including clipped requests.
 */
function tinyConvexPatch(
  src: Pick<PolygonSource, "pts" | "color" | "opacity" | "aa">,
  rx: number,
  ry: number,
  rw: number,
  rh: number,
): DecodedImage | null | undefined {
  if (!src.aa || src.pts.length > 26 * 2) return undefined;
  const [x, y, w, h] = polygonBBox(src.pts);
  if (w > 2 || h > 2 || w <= 0 || h <= 0) return undefined;
  type Point = { x: number; y: number };
  const points: Point[] = [];
  for (let i = 0; i < src.pts.length; i += 2) {
    const p = { x: src.pts[i], y: src.pts[i + 1] };
    const last = points.at(-1);
    if (!last || last.x !== p.x || last.y !== p.y) points.push(p);
  }
  if (points.length > 1 && points[0].x === points.at(-1)!.x && points[0].y === points.at(-1)!.y)
    points.pop();
  if (points.length < 3 || new Set(points.map((p) => `${p.x},${p.y}`)).size !== points.length)
    return undefined;
  let winding = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i],
      b = points[(i + 1) % points.length];
    for (const p of points) {
      const cross = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
      if (cross === 0) continue;
      if (!winding) winding = Math.sign(cross);
      else if (winding * cross < 0) return undefined;
    }
  }
  if (!winding) return undefined;
  const clip = (input: Point[], axis: "x" | "y", edge: number, greater: boolean): Point[] => {
    const output: Point[] = [];
    for (let i = 0; i < input.length; i++) {
      const a = input[i],
        b = input[(i + 1) % input.length];
      const insideA = greater ? a[axis] >= edge : a[axis] <= edge;
      const insideB = greater ? b[axis] >= edge : b[axis] <= edge;
      if (insideA) output.push(a);
      if (insideA !== insideB) {
        const t = (edge - a[axis]) / (b[axis] - a[axis]);
        output.push({ x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) });
      }
    }
    return output;
  };
  let rgba: Uint8Array | null = null;
  for (let py = Math.max(ry, y); py < Math.min(ry + rh, y + h); py++) {
    for (let px = Math.max(rx, x); px < Math.min(rx + rw, x + w); px++) {
      let polygon = clip(points, "x", px, true);
      polygon = clip(polygon, "x", px + 1, false);
      polygon = clip(polygon, "y", py, true);
      polygon = clip(polygon, "y", py + 1, false);
      let twiceArea = 0;
      for (let i = 0; i < polygon.length; i++) {
        const a = polygon[i],
          b = polygon[(i + 1) % polygon.length];
        twiceArea += (a.x - px) * (b.y - py) - (b.x - px) * (a.y - py);
      }
      const alpha = Math.round(Math.min(1, Math.abs(twiceArea) / 2) * src.opacity * 255);
      if (!alpha) continue;
      rgba ??= new Uint8Array(rw * rh * 4);
      const i = ((py - ry) * rw + px - rx) * 4;
      rgba.set([(src.color >> 16) & 255, (src.color >> 8) & 255, src.color & 255, alpha], i);
    }
  }
  return rgba ? { w: rw, h: rh, rgba } : null;
}

/**
 * Coverage of the polygon over the rectangle (rx, ry, rw, rh) as a straight-alpha RGBA patch
 * (rgb = colour, a = coverage × opacity), or null when nothing is covered.
 */
export function polygonPatch(
  src: Pick<PolygonSource, "pts" | "color" | "opacity" | "aa">,
  rx: number,
  ry: number,
  rw: number,
  rh: number,
): DecodedImage | null {
  if (rw <= 0 || rh <= 0) return null;
  const pts = src.pts;
  const n = pts.length >> 1;
  if (n < 3) return null;
  const exact = tinyConvexPatch(src, rx, ry, rw, rh);
  if (exact !== undefined) return exact;
  const ss = src.aa ? 4 : 1;
  const levels = ss * ss;
  // Edges that reach into the rectangle's rows (closing edge included).
  const ex0: number[] = [];
  const ey0: number[] = [];
  const ex1: number[] = [];
  const ey1: number[] = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const ya = pts[i * 2 + 1];
    const yb = pts[j * 2 + 1];
    if (ya === yb) continue;
    if (Math.max(ya, yb) < ry || Math.min(ya, yb) >= ry + rh) continue;
    ex0.push(pts[i * 2]);
    ey0.push(ya);
    ex1.push(pts[j * 2]);
    ey1.push(yb);
  }
  if (ex0.length === 0) return null;
  const cov = new Uint16Array(rw * rh);
  const xs: number[] = [];
  const ws: number[] = [];
  const order: number[] = [];
  let any = false;
  for (let row = 0; row < rh; row++) {
    for (let j = 0; j < ss; j++) {
      const sy = ry + row + (j + 0.5) / ss;
      xs.length = 0;
      ws.length = 0;
      for (let e = 0; e < ex0.length; e++) {
        const ya = ey0[e];
        const yb = ey1[e];
        const lo = ya < yb ? ya : yb;
        const hi = ya < yb ? yb : ya;
        if (sy < lo || sy >= hi) continue;
        xs.push(ex0[e] + ((sy - ya) * (ex1[e] - ex0[e])) / (yb - ya));
        ws.push(yb > ya ? 1 : -1);
      }
      if (xs.length < 2) continue;
      order.length = 0;
      for (let k = 0; k < xs.length; k++) order.push(k);
      order.sort((p, q) => xs[p] - xs[q] || ws[p] - ws[q]);
      let wind = 0;
      for (let k = 0; k < order.length - 1; k++) {
        wind += ws[order[k]];
        if (wind === 0) continue;
        // Samples at (s + 0.5) / ss inside [xa, xb).
        const xa = (xs[order[k]] - rx) * ss - 0.5;
        const xb = (xs[order[k + 1]] - rx) * ss - 0.5;
        let s0 = Math.ceil(xa);
        let s1 = Math.ceil(xb);
        if (s0 < 0) s0 = 0;
        if (s1 > rw * ss) s1 = rw * ss;
        if (s1 <= s0) continue;
        any = true;
        const base = row * rw;
        for (let s = s0; s < s1; s++) cov[base + ((s / ss) | 0)]++;
      }
    }
  }
  if (!any) return null;
  const rgba = new Uint8Array(rw * rh * 4);
  const r = (src.color >> 16) & 255;
  const g = (src.color >> 8) & 255;
  const b = src.color & 255;
  for (let i = 0; i < cov.length; i++) {
    const c = cov[i];
    if (c === 0) continue;
    const o = i * 4;
    rgba[o] = r;
    rgba[o + 1] = g;
    rgba[o + 2] = b;
    rgba[o + 3] = Math.round((c / levels) * src.opacity * 255);
  }
  return { w: rw, h: rh, rgba };
}

/** Removes points closer than `minDist` px to the previous kept point (pointer noise). */
export function simplifyPath(pts: readonly number[], minDist = 0.75): number[] {
  const out: number[] = [];
  for (let i = 0; i + 1 < pts.length; i += 2) {
    const x = pts[i];
    const y = pts[i + 1];
    const n = out.length;
    if (n >= 2 && Math.hypot(x - out[n - 2], y - out[n - 1]) < minDist) continue;
    out.push(x, y);
  }
  return out;
}

/** Area (canvas px², absolute) of a closed path. */
export function pathArea(pts: readonly number[]): number {
  let a = 0;
  const n = pts.length >> 1;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    a += pts[i * 2] * pts[j * 2 + 1] - pts[j * 2] * pts[i * 2 + 1];
  }
  return Math.abs(a) / 2;
}

/**
 * A lasso fill as a schema-v1 `shape` op (filled polygon, identity transform), or null when
 * the path is too small to fill. `pts` are canvas px; at most 10 000 points are kept.
 */
export function lassoFillOp(
  pts: readonly number[],
  color: number,
  author: string,
  opts: { maxPoints?: number; now?: number } = {},
): ShapeOp | null {
  let p = simplifyPath(pts);
  const max = opts.maxPoints ?? 10_000;
  if (p.length / 2 > max) {
    const step = Math.ceil(p.length / 2 / max);
    const thin: number[] = [];
    for (let i = 0; i < p.length; i += 2 * step) thin.push(p[i], p[i + 1]);
    p = thin;
  }
  if (p.length < 6 || pathArea(p) < 4) return null;
  const q = p.map((v) => Math.round(v * SHAPE_UNITS));
  const bbox = polygonBBox(polygonPoints({ pts: q, m: IDENTITY }));
  return {
    v: 1,
    id: newId(),
    by: author,
    t: opts.now ?? Date.now(),
    k: "shape",
    shape: "polygon",
    pts: q,
    m: [...IDENTITY],
    fill: { color },
    opacity: 1,
    aa: true,
    bbox,
  };
}
