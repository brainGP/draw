import type { Affine, BBox, BlobRef, RasterOp } from "../doc/types";
import type { DecodedImage } from "../raster/png";

/**
 * Placed patches: `raster` ops with `place: { patch, at, m }` (doc §4.3). The patch is a piece
 * of a bigger picture (an imported image, or a fill that was moved): its pixel (u, v) sits at
 * (at.x + u, at.y + v) in the picture's own space, and `m` maps that space onto the canvas.
 *
 * Without `m`, or with a whole-pixel move, a placed patch is drawn exactly like a `fill` patch.
 * Otherwise it is resampled on the CPU for any rectangle (like polygons), so the GPU renderer
 * and the CPU reference produce the same bytes on every browser:
 * - each canvas pixel belongs to the one piece whose own rectangle its centre maps into, so the
 *   pieces of one picture tile the canvas with no gaps, overlaps or seams;
 * - colour is bilinear in premultiplied alpha, clamped to the piece's own pixels;
 * - when the picture is shrunk, each pixel averages up to 3×3 samples over its footprint.
 * Imported images keep a transparent one-pixel ring, so their outer edges are anti-aliased.
 */

export type PlacedSource = {
  kind: "placed";
  opId: string;
  hash: string;
  /** The piece's place in its picture (picture px) and its size. */
  ax: number;
  ay: number;
  pw: number;
  ph: number;
  /** Picture → canvas, and its inverse. */
  m: Affine;
  inv: Affine;
  /** Integer canvas bounding box. */
  x: number;
  y: number;
  w: number;
  h: number;
};

export const IDENTITY: Affine = [1, 0, 0, 1, 0, 0];

/** a ∘ b: apply b, then a. */
export function multiply(a: Affine, b: Affine): Affine {
  return [
    a[0] * b[0] + a[2] * b[1],
    a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3],
    a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4],
    a[1] * b[4] + a[3] * b[5] + a[5],
  ];
}

export function invert(m: Affine): Affine | null {
  const [a, b, c, d, e, f] = m;
  const det = a * d - b * c;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null;
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
}

export function apply(m: Affine, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

/** A whole-pixel move (or no move): drawn through the exact patch path. */
export function integerTranslation(m: Affine | undefined): [number, number] | null {
  if (!m) return [0, 0];
  const [a, b, c, d, e, f] = m;
  if (a !== 1 || b !== 0 || c !== 0 || d !== 1) return null;
  return Number.isInteger(e) && Number.isInteger(f) ? [e, f] : null;
}

/** Integer canvas bounds of a rectangle (x, y, w, h) carried through `m`. */
export function transformedBBox(m: Affine, x: number, y: number, w: number, h: number): BBox {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const [px, py] of [
    [x, y],
    [x + w, y],
    [x, y + h],
    [x + w, y + h],
  ]) {
    const [cx, cy] = apply(m, px, py);
    x0 = Math.min(x0, cx);
    y0 = Math.min(y0, cy);
    x1 = Math.max(x1, cx);
    y1 = Math.max(y1, cy);
  }
  const fx = Math.floor(x0);
  const fy = Math.floor(y0);
  return [fx, fy, Math.ceil(x1) - fx, Math.ceil(y1) - fy];
}

/** The render source for a placed patch, or null when `m` can't be inverted. */
export function placedSource(
  op: Pick<RasterOp, "id"> & { place: NonNullable<RasterOp["place"]> },
  ref: Pick<BlobRef, "w" | "h">,
): PlacedSource | null {
  const m = op.place.m ?? IDENTITY;
  const inv = invert(m);
  if (!inv) return null;
  const [ax, ay] = op.place.at;
  const [x, y, w, h] = transformedBBox(m, ax, ay, ref.w, ref.h);
  return {
    kind: "placed",
    opId: op.id,
    hash: op.place.patch,
    ax,
    ay,
    pw: ref.w,
    ph: ref.h,
    m: [...m] as Affine,
    inv,
    x,
    y,
    w,
    h,
  };
}

/** Samples per axis for a pixel footprint: 1 at full size, up to 3 when shrunk. */
function footprint(m: Affine): number {
  const sx = Math.hypot(m[0], m[1]);
  const sy = Math.hypot(m[2], m[3]);
  const s = Math.min(sx, sy);
  return s >= 1 ? 1 : Math.min(3, Math.ceil(1 / s));
}

/**
 * The placed patch over the canvas rectangle (rx, ry, rw, rh) as straight-alpha RGBA, or null
 * when no pixel there belongs to it.
 */
export function placedPatch(
  src: Pick<PlacedSource, "ax" | "ay" | "pw" | "ph" | "m" | "inv">,
  img: DecodedImage,
  rx: number,
  ry: number,
  rw: number,
  rh: number,
): DecodedImage | null {
  if (rw <= 0 || rh <= 0 || img.w !== src.pw || img.h !== src.ph) return null;
  const [ia, ib, ic, id, ie, iff] = src.inv;
  const { ax, ay, pw, ph } = src;
  const px = img.rgba;
  const n = footprint(src.m);
  const out = new Uint8Array(rw * rh * 4);
  const acc = [0, 0, 0, 0];
  const sample = (u: number, v: number) => {
    // Bilinear, premultiplied, clamped to the piece (sample centres at integer u, v).
    u = u < 0 ? 0 : u > pw - 1 ? pw - 1 : u;
    v = v < 0 ? 0 : v > ph - 1 ? ph - 1 : v;
    const u0 = Math.floor(u);
    const v0 = Math.floor(v);
    const u1 = u0 + 1 < pw ? u0 + 1 : u0;
    const v1 = v0 + 1 < ph ? v0 + 1 : v0;
    const fu = u - u0;
    const fv = v - v0;
    const w00 = (1 - fu) * (1 - fv);
    const w10 = fu * (1 - fv);
    const w01 = (1 - fu) * fv;
    const w11 = fu * fv;
    const i00 = (v0 * pw + u0) * 4;
    const i10 = (v0 * pw + u1) * 4;
    const i01 = (v1 * pw + u0) * 4;
    const i11 = (v1 * pw + u1) * 4;
    const a00 = px[i00 + 3] * w00;
    const a10 = px[i10 + 3] * w10;
    const a01 = px[i01 + 3] * w01;
    const a11 = px[i11 + 3] * w11;
    for (let c = 0; c < 3; c++)
      acc[c] += px[i00 + c] * a00 + px[i10 + c] * a10 + px[i01 + c] * a01 + px[i11 + c] * a11;
    acc[3] += a00 + a10 + a01 + a11;
  };
  let any = false;
  for (let y = 0; y < rh; y++) {
    for (let x = 0; x < rw; x++) {
      const cx = rx + x + 0.5;
      const cy = ry + y + 0.5;
      // The piece owns this pixel when the pixel's centre lands inside its rectangle.
      const lx = ia * cx + ic * cy + ie - ax;
      const ly = ib * cx + id * cy + iff - ay;
      if (lx < 0 || ly < 0 || lx >= pw || ly >= ph) continue;
      acc[0] = acc[1] = acc[2] = acc[3] = 0;
      if (n === 1) sample(lx - 0.5, ly - 0.5);
      else {
        for (let sy = 0; sy < n; sy++) {
          for (let sx = 0; sx < n; sx++) {
            const qx = rx + x + (sx + 0.5) / n;
            const qy = ry + y + (sy + 0.5) / n;
            sample(ia * qx + ic * qy + ie - ax - 0.5, ib * qx + id * qy + iff - ay - 0.5);
          }
        }
      }
      const k = n * n;
      const a = acc[3] / k; // 0–255 (weights sum to 1 per sample)
      if (a <= 0) continue;
      const o = (y * rw + x) * 4;
      const aa = Math.round(a);
      if (aa === 0) continue;
      out[o] = Math.min(255, Math.round(acc[0] / acc[3]));
      out[o + 1] = Math.min(255, Math.round(acc[1] / acc[3]));
      out[o + 2] = Math.min(255, Math.round(acc[2] / acc[3]));
      out[o + 3] = aa;
      any = true;
    }
  }
  return any ? { w: rw, h: rh, rgba: out } : null;
}
