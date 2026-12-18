import { generateDabs } from "../brush/dabs";
import type { BrushParams } from "../brush/params";
import { newId } from "../core/id";
import {
  apply,
  IDENTITY,
  integerTranslation,
  invert,
  multiply,
  transformedBBox,
} from "../render/placed";
import { polygonBBox, polygonPoints } from "../render/polygon";
import type { DecodedImage } from "../raster/png";
import { decodeSamples, encodeSamples, type StrokeSample } from "../stroke/smp1";
import { prepareBrush, type PreparedBrush } from "./store";
import type { Affine, BBox, BlobRef, KnownOp, RasterOp, StrokeOp } from "./types";

/**
 * Moving, scaling, rotating and flipping drawn things (the select tool). Ops are immutable, so
 * a transform makes new ops that replace the old ones in place (DocTx.replaceOp):
 * - strokes keep their brush and seed; their samples are carried through the transform and
 *   the brush size is scaled by √|det|, so lines stay sharp at any size;
 * - lasso shapes compose their own affine;
 * - fills and placed patches become placed patches of the same blob with the new affine: no
 *   pixels are re-encoded, so moving something many times never blurs it.
 */

export type TransformCtx = {
  brushOf(hash: string): BrushParams | undefined;
  blobRef(hash: string): BlobRef | undefined;
  /** Decoded patch pixels when available (for hit tests that look at alpha). */
  patchImage?(hash: string): DecodedImage | null;
};

export type Rect = { x: number; y: number; w: number; h: number };

export type Replacement = { oldId: string; op: KnownOp; brush?: PreparedBrush };

/** Rounds away floating-point dust so repeated edits stay exact (a whole-pixel move stays one). */
export function snapAffine(m: Affine): Affine {
  return m.map((v, i) => {
    const r = Math.round(v);
    const eps = i < 4 ? 1e-9 : 1e-6;
    return (Math.abs(v - r) < eps ? r : v) + 0; // + 0 turns −0 into 0
  }) as Affine;
}

const isIdentity = (m: Affine) => m.every((v, i) => v === IDENTITY[i]);

/** Uniform size factor of the transform (√|det|). */
export function scaleOf(m: Affine): number {
  return Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
}

/** Rotation of the transform in degrees (of its x axis). */
export function rotationOf(m: Affine): number {
  return (Math.atan2(m[1], m[0]) * 180) / Math.PI;
}

/* ------------------------------------------------------------------ hit tests */

const intersects = (a: Rect, b: BBox) =>
  a.x < b[0] + b[2] && a.x + a.w > b[0] && a.y < b[1] + b[3] && a.y + a.h > b[1];

function segmentHitsRect(x0: number, y0: number, x1: number, y1: number, r: Rect): boolean {
  // Liang–Barsky clip of the segment against the rectangle.
  let t0 = 0;
  let t1 = 1;
  const dx = x1 - x0;
  const dy = y1 - y0;
  const edges: [number, number][] = [
    [-dx, x0 - r.x],
    [dx, r.x + r.w - x0],
    [-dy, y0 - r.y],
    [dy, r.y + r.h - y0],
  ];
  for (const [p, q] of edges) {
    if (p === 0) {
      if (q < 0) return false;
      continue;
    }
    const t = q / p;
    if (p < 0) {
      if (t > t1) return false;
      if (t > t0) t0 = t;
    } else {
      if (t < t0) return false;
      if (t < t1) t1 = t;
    }
  }
  return true;
}

function pointInPolygon(pts: Float64Array, x: number, y: number): boolean {
  // Non-zero winding (the fill rule polygons are drawn with).
  let wn = 0;
  const n = pts.length >> 1;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = pts[i * 2];
    const yi = pts[i * 2 + 1];
    const xj = pts[j * 2];
    const yj = pts[j * 2 + 1];
    const cross = (xi - xj) * (y - yj) - (x - xj) * (yi - yj);
    if (yj <= y) {
      if (yi > y && cross > 0) wn++;
    } else if (yi <= y && cross < 0) wn--;
  }
  return wn !== 0;
}

/** Does any non-transparent pixel of a patch placed by `m` fall inside the rectangle? */
function patchHits(
  img: DecodedImage | null | undefined,
  at: [number, number],
  size: { w: number; h: number },
  m: Affine,
  bbox: BBox,
  r: Rect,
): boolean {
  if (!intersects(r, bbox)) return false;
  if (!img || img.w !== size.w || img.h !== size.h) return true;
  const inv = invert(m);
  if (!inv) return false;
  const x0 = Math.max(r.x, bbox[0]);
  const y0 = Math.max(r.y, bbox[1]);
  const x1 = Math.min(r.x + r.w, bbox[0] + bbox[2]);
  const y1 = Math.min(r.y + r.h, bbox[1] + bbox[3]);
  // Look at no more than ~16k points: every pixel of small areas, a grid over big ones.
  const step = Math.max(1, Math.sqrt(((x1 - x0) * (y1 - y0)) / 16384));
  for (let y = y0 + step / 2; y < y1; y += step) {
    for (let x = x0 + step / 2; x < x1; x += step) {
      const [lx, ly] = apply(inv, x, y);
      const u = Math.floor(lx - at[0]);
      const v = Math.floor(ly - at[1]);
      if (u < 0 || v < 0 || u >= img.w || v >= img.h) continue;
      if (img.rgba[(v * img.w + u) * 4 + 3] > 8) return true;
    }
  }
  return false;
}

/**
 * True when some visible part of the op lies inside the rectangle (canvas px): a stroke's
 * path (widened by its brush), a shape's area or outline, a patch's painted pixels.
 */
export function opHits(op: KnownOp, r: Rect, ctx: TransformCtx): boolean {
  if (!intersects(r, op.bbox)) return false;
  switch (op.k) {
    case "stroke": {
      const brush = ctx.brushOf(op.brush);
      const rad = brush ? brush.size / 2 : 0;
      const g: Rect = { x: r.x - rad, y: r.y - rad, w: r.w + rad * 2, h: r.h + rad * 2 };
      let s;
      try {
        s = decodeSamples(op.samples);
      } catch {
        return false;
      }
      for (let i = 0; i < s.n; i++) {
        const x = s.x[i];
        const y = s.y[i];
        if (x >= g.x && x <= g.x + g.w && y >= g.y && y <= g.y + g.h) return true;
        if (i > 0 && segmentHitsRect(s.x[i - 1], s.y[i - 1], x, y, g)) return true;
      }
      return false;
    }
    case "shape": {
      const pts = polygonPoints(op);
      const n = pts.length >> 1;
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        if (segmentHitsRect(pts[i * 2], pts[i * 2 + 1], pts[j * 2], pts[j * 2 + 1], r)) return true;
      }
      // The rectangle may sit entirely inside the shape.
      return !!op.fill && pointInPolygon(pts, r.x + r.w / 2, r.y + r.h / 2);
    }
    case "fill": {
      const ref = ctx.blobRef(op.patch);
      if (!ref) return false;
      return patchHits(ctx.patchImage?.(op.patch), op.at, ref, IDENTITY, op.bbox, r);
    }
    case "raster": {
      if (!op.place) return false;
      const ref = ctx.blobRef(op.place.patch);
      if (!ref) return false;
      return patchHits(
        ctx.patchImage?.(op.place.patch),
        op.place.at,
        ref,
        op.place.m ?? IDENTITY,
        op.bbox,
        r,
      );
    }
    default:
      return intersects(r, op.bbox);
  }
}

/**
 * The ops to select for a rectangle: every op it touches, plus the rest of any stroke chain
 * (`cont`) it touches, since a long stroke is stored as several ops drawn as one.
 */
export function opsInRect(ops: readonly KnownOp[], r: Rect, ctx: TransformCtx): Set<string> {
  const hit = new Set<string>();
  for (const op of ops) if (opHits(op, r, ctx)) hit.add(op.id);
  return withChains(ops, hit);
}

/** A click picks one topmost painted object, retaining its continuation and later erases. */
export function pickOps(ops: readonly KnownOp[], r: Rect, ctx: TransformCtx): Set<string> {
  const eraser = (op: KnownOp) => op.k === "stroke" && ctx.brushOf(op.brush)?.eraser;
  for (let i = ops.length - 1; i >= 0; i--) {
    const op = ops[i];
    if (eraser(op) || !opHits(op, r, ctx)) continue;
    const ids = withChains(ops, new Set([op.id]));
    const bounds = opsBounds(ops.filter((o) => ids.has(o.id)));
    if (bounds) {
      const [x, y, w, h] = bounds;
      const first = ops.findIndex((o) => ids.has(o.id));
      for (let j = first + 1; j < ops.length; j++) {
        if (eraser(ops[j]) && opHits(ops[j], { x, y, w, h }, ctx)) ids.add(ops[j].id);
      }
    }
    return withChains(ops, ids);
  }
  return new Set();
}

/** UI objects, not storage rows: continuations and attached erases are not extra objects. */
export function selectionItemCount(ops: readonly KnownOp[], ctx: TransformCtx): number {
  const ids = new Set(ops.map((o) => o.id));
  const hasPaint = ops.some((o) => o.k !== "stroke" || !ctx.brushOf(o.brush)?.eraser);
  return ops.reduce(
    (n, op) =>
      n +
      (op.k === "stroke" &&
      ((op.cont && ids.has(op.cont)) || (hasPaint && ctx.brushOf(op.brush)?.eraser))
        ? 0
        : 1),
    0,
  );
}

/** Adds the whole continuation chain of every selected stroke. */
export function withChains(ops: readonly KnownOp[], ids: ReadonlySet<string>): Set<string> {
  const out = new Set(ids);
  const next = new Map<string, string>();
  const prev = new Map<string, string>();
  for (const op of ops) {
    if (op.k === "stroke" && op.cont) {
      next.set(op.cont, op.id);
      prev.set(op.id, op.cont);
    }
  }
  for (const id of ids) {
    let p = prev.get(id);
    while (p && !out.has(p)) {
      out.add(p);
      p = prev.get(p);
    }
    let n = next.get(id);
    while (n && !out.has(n)) {
      out.add(n);
      n = next.get(n);
    }
  }
  return out;
}

/** Integer canvas bounds of some ops (their stored bounding boxes), or null when none. */
export function opsBounds(ops: readonly KnownOp[]): BBox | null {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const op of ops) {
    const [x, y, w, h] = op.bbox;
    if (w <= 0 && h <= 0) continue;
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x + w);
    y1 = Math.max(y1, y + h);
  }
  return Number.isFinite(x0) ? [x0, y0, x1 - x0, y1 - y0] : null;
}

/* ------------------------------------------------------------------ transforms */

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/** The brush for a stroke drawn through `m`: same brush, size × √|det|, fixed tips turned. */
function transformBrush(b: BrushParams, m: Affine): BrushParams {
  const s = scaleOf(m);
  const rot = rotationOf(m);
  const flip = m[0] * m[3] - m[1] * m[2] < 0;
  let out = b;
  if (Math.abs(s - 1) > 1e-6) out = { ...out, size: clamp(b.size * s, 0.5, 1000) };
  if (b.tip.roundness < 1 && b.dynamics.rotation === "fixed" && (rot !== 0 || flip)) {
    let a = (flip ? -b.tip.angle : b.tip.angle) + rot;
    a = ((((a + 180) % 360) + 360) % 360) - 180;
    out = { ...out, tip: { ...out.tip, angle: a } };
  }
  return out;
}

function transformStrokeSamples(op: StrokeOp, m: Affine): Uint8Array {
  const s = decodeSamples(op.samples);
  const sc = scaleOf(m) || 1;
  // The linear part without its scale: turns (and mirrors) direction-like channels.
  const la = m[0] / sc;
  const lb = m[1] / sc;
  const lc = m[2] / sc;
  const ld = m[3] / sc;
  const out: StrokeSample[] = [];
  let t = 0;
  for (let i = 0; i < s.n; i++) {
    const [x, y] = apply(m, s.x[i], s.y[i]);
    const smp: StrokeSample = { x, y };
    if (s.pressure) smp.pressure = s.pressure[i];
    if (s.tiltX && s.tiltY) {
      const tx = s.tiltX[i];
      const ty = s.tiltY[i];
      smp.tiltX = clamp(la * tx + lc * ty, -90, 90);
      smp.tiltY = clamp(lb * tx + ld * ty, -90, 90);
    }
    if (s.twist) {
      const a = (s.twist[i] * Math.PI) / 180;
      const vx = Math.cos(a);
      const vy = Math.sin(a);
      const deg = (Math.atan2(lb * vx + ld * vy, la * vx + lc * vy) * 180) / Math.PI;
      smp.twist = (deg + 360) % 360;
    }
    if (s.dt) {
      t += s.dt[i];
      smp.t = t;
    }
    out.push(smp);
  }
  return encodeSamples(out, {
    pressure: !!s.pressure,
    tilt: !!s.tiltX,
    twist: !!s.twist,
    time: !!s.dt,
  });
}

/** Unions bounding boxes; an empty one is ignored. */
function unionBox(a: BBox | null, b: BBox): BBox {
  if (!a) return b;
  const x0 = Math.min(a[0], b[0]);
  const y0 = Math.min(a[1], b[1]);
  return [x0, y0, Math.max(a[0] + a[2], b[0] + b[2]) - x0, Math.max(a[1] + a[3], b[1] + b[3]) - y0];
}

/**
 * New ops for `ops` drawn through `m` (canvas → canvas). Every new op gets a fresh id (`ids`
 * maps old → new, continuation links follow it). With `copy`, the results are meant to be
 * added as copies rather than replace the originals; nothing else differs.
 * Ops that can't be transformed (unknown brush, damaged samples) are left out.
 */
export async function transformOps(
  ops: readonly KnownOp[],
  m0: Affine,
  ctx: TransformCtx,
  opts: { author?: string; now?: number } = {},
): Promise<Replacement[]> {
  const m = snapAffine(m0);
  const now = opts.now ?? Date.now();
  const ids = new Map(ops.map((o) => [o.id, newId()]));
  const prepared = new Map<string, Promise<PreparedBrush>>();
  const out: Replacement[] = [];
  // Strokes of one chain share one bounding box, the way they were committed.
  const chainOf = new Map<string, string>();
  for (const op of ops) {
    if (op.k !== "stroke") continue;
    chainOf.set(op.id, op.cont && chainOf.has(op.cont) ? chainOf.get(op.cont)! : op.id);
  }
  const chainBox = new Map<string, BBox | null>();
  const base = (op: KnownOp) => ({
    v: 1 as const,
    id: ids.get(op.id)!,
    by: opts.author ?? op.by,
    t: now,
    ...(op.clip ? { clip: op.clip } : {}),
  });
  for (const op of ops) {
    switch (op.k) {
      case "stroke": {
        const brush = ctx.brushOf(op.brush);
        if (!brush) continue;
        let samples: Uint8Array;
        try {
          samples = transformStrokeSamples(op, m);
        } catch {
          continue;
        }
        const nb = transformBrush(brush, m);
        let pb: PreparedBrush | undefined;
        let hash = op.brush;
        if (nb !== brush) {
          const key = JSON.stringify(nb);
          if (!prepared.has(key)) prepared.set(key, prepareBrush(nb));
          pb = await prepared.get(key)!;
          hash = pb.hash;
        }
        const dabs = generateDabs(nb, op.seed, decodeSamples(samples));
        const chain = chainOf.get(op.id)!;
        chainBox.set(chain, unionBox(chainBox.get(chain) ?? null, dabs.bbox()));
        const next: StrokeOp = {
          ...op,
          ...base(op),
          brush: hash,
          samples,
          bbox: [0, 0, 0, 0],
          ...(op.cont ? { cont: ids.get(op.cont) ?? op.cont } : {}),
        };
        out.push({ oldId: op.id, op: next, ...(pb ? { brush: pb } : {}) });
        break;
      }
      case "shape": {
        const nm = snapAffine(multiply(m, op.m));
        const pts = polygonPoints({ pts: op.pts, m: nm });
        let bbox = polygonBBox(pts);
        if (op.stroke) {
          const pad = Math.ceil((op.stroke.width * scaleOf(m)) / 2) + 1;
          bbox = [bbox[0] - pad, bbox[1] - pad, bbox[2] + pad * 2, bbox[3] + pad * 2];
        }
        out.push({
          oldId: op.id,
          op: {
            ...op,
            ...base(op),
            m: nm,
            ...(op.stroke ? { stroke: { ...op.stroke, width: op.stroke.width * scaleOf(m) } } : {}),
            bbox,
          },
        });
        break;
      }
      case "fill": {
        const ref = ctx.blobRef(op.patch);
        if (!ref) continue;
        const t = integerTranslation(m);
        if (t) {
          const at: [number, number] = [op.at[0] + t[0], op.at[1] + t[1]];
          out.push({
            oldId: op.id,
            op: { ...op, ...base(op), at, bbox: [at[0], at[1], ref.w, ref.h] },
          });
          break;
        }
        const next: RasterOp = {
          ...base(op),
          k: "raster",
          place: { patch: op.patch, at: [...op.at], m },
          bbox: transformedBBox(m, op.at[0], op.at[1], ref.w, ref.h),
        };
        out.push({ oldId: op.id, op: next });
        break;
      }
      case "raster": {
        if (!op.place) continue;
        const ref = ctx.blobRef(op.place.patch);
        if (!ref) continue;
        const nm = snapAffine(multiply(m, op.place.m ?? IDENTITY));
        const place = isIdentity(nm)
          ? { patch: op.place.patch, at: op.place.at }
          : { patch: op.place.patch, at: op.place.at, m: nm };
        out.push({
          oldId: op.id,
          op: {
            ...base(op),
            k: "raster",
            place,
            bbox: transformedBBox(nm, op.place.at[0], op.place.at[1], ref.w, ref.h),
          },
        });
        break;
      }
      case "text": {
        out.push({ oldId: op.id, op: { ...op, ...base(op), m: snapAffine(multiply(m, op.m)) } });
        break;
      }
    }
  }
  for (const r of out) {
    if (r.op.k !== "stroke") continue;
    const box = chainBox.get(chainOf.get(r.oldId)!);
    if (box) r.op.bbox = box;
  }
  return out;
}
