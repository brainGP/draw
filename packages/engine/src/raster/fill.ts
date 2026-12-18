import { newId } from "../core/id";
import { prepareBlob } from "../doc/blobs";
import { LIMITS } from "../doc/schema";
import type { BlobRef, FillOp } from "../doc/types";
import { encodePng } from "./png";

/**
 * Bucket fill (paint bucket): flood the area around a point of the composite image and turn
 * it into `fill` ops whose patches are lossless PNGs. Pure CPU code, shared by the studio and
 * tests.
 *
 * Patches are kept inline in the document (≤ 16 KiB each, doc §5) so they reach every
 * collaborator and the server with the CRDT: a fill that encodes bigger is split into pieces.
 */

export type FillStyle = "solid" | "linear" | "radial";

export type FillOptions = {
  /** 0–255: how different (largest channel difference) a pixel may be and still be filled. */
  tolerance: number;
  /** Close openings in outlines up to about 2 × gap px wide (0: off). */
  gap?: number;
  /** Grow the area by this many px, under the antialiased edge of line art. */
  expand: number;
  /** Feather (blur) radius in px: 0 = crisp edge. */
  soften: number;
  style: FillStyle;
  /** 0xRRGGBB. */
  color: number;
  /** Second colour, for gradients. */
  color2: number;
  /** 0–1. */
  opacity: number;
  /**
   * Gradient direction in canvas px: linear runs from → to; radial is centred on `from` and
   * reaches the colour2 at `to`. Without it, linear runs top to bottom over the area and
   * radial reaches out to the area's farthest pixel.
   */
  from?: { x: number; y: number };
  to?: { x: number; y: number };
};

export const DEFAULT_FILL: Omit<FillOptions, "color" | "color2"> = {
  tolerance: 40,
  expand: 1,
  soften: 0,
  style: "solid",
  opacity: 1,
};

export type Rect = { x: number; y: number; w: number; h: number };

export class OpenFillAreaError extends Error {
  constructor() {
    super(
      "Can't fill the background. Close the shape's outline and tap inside it. Change the canvas background separately.",
    );
    this.name = "OpenFillAreaError";
  }
}

/**
 * Pixels connected (4-way) to (x, y) whose colour is within `tolerance` of the seed's.
 * `rgba` is the w × h composite. Returns a 0/1 mask and the area's bounds, or null when the
 * point is outside the image.
 *
 * `gap` (px) closes openings in outlines up to about 2 × gap wide, so tapping inside a
 * circle that wasn't quite closed fills the circle, not everything around it: the fill
 * first spreads only where it is more than `gap` px from any line (so it can't squeeze
 * through a small opening), then grows back up to `gap` px into the corners it skipped.
 */
export function floodMask(
  rgba: Uint8Array | Uint8ClampedArray,
  w: number,
  h: number,
  x: number,
  y: number,
  tolerance: number,
  gap = 0,
  rejectCanvasEdge = false,
): { mask: Uint8Array; bounds: Rect; count: number } | null {
  x = Math.floor(x);
  y = Math.floor(y);
  if (x < 0 || y < 0 || x >= w || y >= h) return null;
  if (rejectCanvasEdge && (x === 0 || y === 0 || x === w - 1 || y === h - 1))
    throw new OpenFillAreaError();
  const s = (y * w + x) * 4;
  const r0 = rgba[s];
  const g0 = rgba[s + 1];
  const b0 = rgba[s + 2];
  const a0 = rgba[s + 3];
  const tol = Math.max(0, Math.min(255, tolerance));
  const n = w * h;
  // Which pixels may be filled at all: close enough to the colour under the tap.
  const open = new Uint8Array(n);
  let openCount = 0;
  for (let i = 0, p = 0; i < n; i++, p += 4)
    openCount += open[i] =
      Math.abs(rgba[p] - r0) <= tol &&
      Math.abs(rgba[p + 1] - g0) <= tol &&
      Math.abs(rgba[p + 2] - b0) <= tol &&
      Math.abs(rgba[p + 3] - a0) <= tol
        ? 1
        : 0;
  if (rejectCanvasEdge && openCount === n) throw new OpenFillAreaError();
  const seed = y * w + x;
  const g = Math.max(0, Math.min(64, Math.round(gap)));
  if (g > 0) {
    const dist = lineDistance(open, w, h, g + 1);
    if (dist[seed] > g) {
      const core = new Uint8Array(n);
      for (let i = 0; i < n; i++) core[i] = dist[i] > g ? 1 : 0;
      const inner = scanFill(core, w, h, seed, rejectCanvasEdge);
      const grown = regrow(inner.mask, open, w, h, g + 1);
      const b = grown.bounds;
      if (
        rejectCanvasEdge &&
        grown.count > 0 &&
        (b.x === 0 || b.y === 0 || b.x + b.w === w || b.y + b.h === h)
      )
        throw new OpenFillAreaError();
      return grown;
    }
    // Tapped in a spot narrower than the gap (a small pocket): fill it plainly.
  }
  return scanFill(open, w, h, seed, rejectCanvasEdge);
}

/** Scanline flood over `pass` (1 = may fill) from `seed`. */
function scanFill(pass: Uint8Array, w: number, h: number, seed: number, rejectCanvasEdge = false) {
  const mask = new Uint8Array(w * h);
  let x0 = w;
  let x1 = -1;
  let y0 = h;
  let y1 = -1;
  let count = 0;
  const stack: number[] = [seed];
  while (stack.length) {
    const i = stack.pop()!;
    if (mask[i] || !pass[i]) continue;
    const py = (i / w) | 0;
    const row = py * w;
    let l = i - row;
    let r = l;
    while (l > 0 && !mask[row + l - 1] && pass[row + l - 1]) l--;
    while (r < w - 1 && !mask[row + r + 1] && pass[row + r + 1]) r++;
    if (rejectCanvasEdge && (py === 0 || py === h - 1 || l === 0 || r === w - 1))
      throw new OpenFillAreaError();
    for (let px = l; px <= r; px++) mask[row + px] = 1;
    count += r - l + 1;
    if (l < x0) x0 = l;
    if (r > x1) x1 = r;
    if (py < y0) y0 = py;
    if (py > y1) y1 = py;
    for (const ny of [py - 1, py + 1]) {
      if (ny < 0 || ny >= h) continue;
      const nrow = ny * w;
      let inRun = false;
      for (let px = l; px <= r; px++) {
        const j = nrow + px;
        const ok = !mask[j] && pass[j] === 1;
        if (ok && !inRun) stack.push(j);
        inRun = ok;
      }
    }
  }
  if (x1 < 0) return { mask, bounds: { x: 0, y: 0, w: 0, h: 0 }, count: 0 };
  return { mask, bounds: { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 }, count };
}

/**
 * Chessboard distance (px) from each open pixel to the nearest closed one, capped at `cap`
 * (closed pixels are 0). The image edge doesn't count as a line.
 */
function lineDistance(open: Uint8Array, w: number, h: number, cap: number): Uint8Array {
  const d = new Uint8Array(w * h);
  for (let i = 0; i < d.length; i++) d[i] = open[i] ? cap : 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!d[i]) continue;
      let m = d[i];
      if (x > 0) m = Math.min(m, d[i - 1] + 1);
      if (y > 0) {
        m = Math.min(m, d[i - w] + 1);
        if (x > 0) m = Math.min(m, d[i - w - 1] + 1);
        if (x < w - 1) m = Math.min(m, d[i - w + 1] + 1);
      }
      d[i] = m;
    }
  for (let y = h - 1; y >= 0; y--)
    for (let x = w - 1; x >= 0; x--) {
      const i = y * w + x;
      if (!d[i]) continue;
      let m = d[i];
      if (x < w - 1) m = Math.min(m, d[i + 1] + 1);
      if (y < h - 1) {
        m = Math.min(m, d[i + w] + 1);
        if (x < w - 1) m = Math.min(m, d[i + w + 1] + 1);
        if (x > 0) m = Math.min(m, d[i + w - 1] + 1);
      }
      d[i] = m;
    }
  return d;
}

/** Grows `mask` by up to `steps` px (8-way) over open pixels: back into corners and edges. */
function regrow(mask: Uint8Array, open: Uint8Array, w: number, h: number, steps: number) {
  let frontier: number[] = [];
  for (let i = 0; i < mask.length; i++) if (mask[i]) frontier.push(i);
  for (let s = 0; s < steps && frontier.length; s++) {
    const next: number[] = [];
    for (const i of frontier) {
      const x = i % w;
      const y = (i / w) | 0;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= w) continue;
          const j = ny * w + nx;
          if (mask[j] || !open[j]) continue;
          mask[j] = 1;
          next.push(j);
        }
      }
    }
    frontier = next;
  }
  let x0 = w;
  let x1 = -1;
  let y0 = h;
  let y1 = -1;
  let count = 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (mask[y * w + x]) {
        count++;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
  return { mask, bounds: { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 }, count };
}

/** Alpha (0–255) over `area`: the mask grown by `expand` px, then feathered by `soften` px. */
export function fillAlpha(
  mask: Uint8Array,
  w: number,
  h: number,
  bounds: Rect,
  expand: number,
  soften: number,
): { alpha: Uint8Array; area: Rect } {
  const grow = Math.max(0, Math.round(expand));
  const blur = Math.max(0, Math.round(soften));
  const pad = grow + blur;
  const ax = Math.max(0, bounds.x - pad);
  const ay = Math.max(0, bounds.y - pad);
  const aw = Math.min(w, bounds.x + bounds.w + pad) - ax;
  const ah = Math.min(h, bounds.y + bounds.h + pad) - ay;
  let a = new Uint8Array(aw * ah);
  for (let y = 0; y < ah; y++) {
    const src = (y + ay) * w + ax;
    for (let x = 0; x < aw; x++) a[y * aw + x] = mask[src + x] ? 255 : 0;
  }
  // Grow: alternate 4- and 8-neighbour steps, which gives a roundish (octagonal) outline.
  for (let step = 0; step < grow; step++) {
    const next = a.slice();
    const diag = step % 2 === 1;
    for (let y = 0; y < ah; y++)
      for (let x = 0; x < aw; x++) {
        const i = y * aw + x;
        if (a[i]) continue;
        const l = x > 0 && a[i - 1];
        const r = x < aw - 1 && a[i + 1];
        const u = y > 0 && a[i - aw];
        const d = y < ah - 1 && a[i + aw];
        let hit = l || r || u || d;
        if (!hit && diag)
          hit =
            (x > 0 && y > 0 && a[i - aw - 1]) ||
            (x < aw - 1 && y > 0 && a[i - aw + 1]) ||
            (x > 0 && y < ah - 1 && a[i + aw - 1]) ||
            (x < aw - 1 && y < ah - 1 && a[i + aw + 1]);
        if (hit) next[i] = 255;
      }
    a = next;
  }
  // Feather: two box-blur passes each way approximate a Gaussian.
  if (blur > 0) {
    const r = Math.max(1, Math.round(blur / 2));
    const tmp = new Float32Array(aw * ah);
    let cur = Float32Array.from(a);
    for (let pass = 0; pass < 2; pass++) {
      boxBlur(cur, tmp, aw, ah, r, true);
      boxBlur(tmp, cur, aw, ah, r, false);
    }
    for (let i = 0; i < a.length; i++) a[i] = Math.round(cur[i]);
    cur = tmp; // release
  }
  return { alpha: a, area: { x: ax, y: ay, w: aw, h: ah } };
}

function boxBlur(
  src: Float32Array,
  dst: Float32Array,
  w: number,
  h: number,
  r: number,
  horiz: boolean,
) {
  const n = horiz ? w : h;
  const lines = horiz ? h : w;
  const step = horiz ? 1 : w;
  const k = 2 * r + 1;
  for (let line = 0; line < lines; line++) {
    const base = horiz ? line * w : line;
    let sum = 0;
    // Edges clamp to 0 (outside the area there is no fill).
    for (let i = -r; i <= r; i++) if (i >= 0 && i < n) sum += src[base + i * step];
    for (let i = 0; i < n; i++) {
      dst[base + i * step] = sum / k;
      const out = i - r;
      const inn = i + r + 1;
      if (out >= 0) sum -= src[base + out * step];
      if (inn < n) sum += src[base + inn * step];
    }
  }
}

const toLinear = (c: number) => {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};
const toSrgb = (v: number) =>
  Math.round(255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055));

/** 1024 steps from colour to colour2, blended in linear light (no muddy middle). */
function gradientTable(c1: number, c2: number): Uint8Array {
  const a = [(c1 >> 16) & 255, (c1 >> 8) & 255, c1 & 255].map(toLinear);
  const b = [(c2 >> 16) & 255, (c2 >> 8) & 255, c2 & 255].map(toLinear);
  const out = new Uint8Array(1024 * 3);
  for (let i = 0; i < 1024; i++) {
    const t = i / 1023;
    for (let c = 0; c < 3; c++) out[i * 3 + c] = toSrgb(a[c] + (b[c] - a[c]) * t);
  }
  return out;
}

/** Straight-alpha RGBA for the area: colour (or gradient) with the given alpha. */
export function fillPixels(alpha: Uint8Array, area: Rect, o: FillOptions): Uint8Array {
  const { w, h } = area;
  const out = new Uint8Array(w * h * 4);
  const op = Math.max(0, Math.min(1, o.opacity));
  const solid = o.style === "solid";
  const table = solid ? null : gradientTable(o.color, o.color2);
  // Gradient geometry in canvas px.
  let fx = 0;
  let fy = 0;
  let dx = 0;
  let dy = 1;
  let len = 1;
  if (o.style === "linear") {
    if (o.from && o.to && Math.hypot(o.to.x - o.from.x, o.to.y - o.from.y) >= 1) {
      fx = o.from.x;
      fy = o.from.y;
      dx = o.to.x - fx;
      dy = o.to.y - fy;
    } else {
      // Top to bottom over the filled area.
      let top = h;
      let bottom = -1;
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++)
          if (alpha[y * w + x]) {
            if (y < top) top = y;
            bottom = y;
            break;
          }
      fx = area.x;
      fy = area.y + Math.max(0, top);
      dx = 0;
      dy = Math.max(1, bottom - top);
    }
    len = dx * dx + dy * dy;
  } else if (o.style === "radial") {
    fx = o.from?.x ?? area.x + w / 2;
    fy = o.from?.y ?? area.y + h / 2;
    if (o.to && Math.hypot(o.to.x - fx, o.to.y - fy) >= 1)
      len = Math.hypot(o.to.x - fx, o.to.y - fy);
    else {
      len = 1;
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++)
          if (alpha[y * w + x])
            len = Math.max(len, Math.hypot(area.x + x + 0.5 - fx, area.y + y + 0.5 - fy));
    }
  }
  const r0 = (o.color >> 16) & 255;
  const g0 = (o.color >> 8) & 255;
  const b0 = o.color & 255;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const a = alpha[i];
      if (!a) continue;
      const p = i * 4;
      if (solid) {
        out[p] = r0;
        out[p + 1] = g0;
        out[p + 2] = b0;
      } else {
        const cx = area.x + x + 0.5;
        const cy = area.y + y + 0.5;
        const t =
          o.style === "linear"
            ? ((cx - fx) * dx + (cy - fy) * dy) / len
            : Math.hypot(cx - fx, cy - fy) / len;
        const k = Math.round(Math.max(0, Math.min(1, t)) * 1023) * 3;
        out[p] = table![k];
        out[p + 1] = table![k + 1];
        out[p + 2] = table![k + 2];
      }
      out[p + 3] = Math.round(a * op);
    }
  }
  return out;
}

export type FillPiece = { op: FillOp; hash: string; ref: BlobRef };

/** Most pieces one fill may make (each ≤ 16 KiB): about 4 MiB of document. */
export const MAX_FILL_PIECES = 256;

export class FillTooDetailedError extends Error {
  constructor() {
    super("This fill is too detailed to share. Try a solid fill or a smaller area.");
    this.name = "FillTooDetailedError";
  }
}

/**
 * Encodes the patch as `fill` ops, splitting it until every piece fits inline in the document.
 * Fully transparent pieces are skipped, and pieces are trimmed to their visible pixels.
 */
export async function fillPieces(
  rgba: Uint8Array,
  area: Rect,
  meta: {
    author: string;
    color: number;
    tolerance: number;
    soft: boolean;
    gap?: number;
    now?: number;
  },
): Promise<FillPiece[]> {
  const pieces: FillPiece[] = [];
  const now = meta.now ?? Date.now();
  const crop = (r: Rect): Rect | null => {
    let x0 = r.x + r.w;
    let y0 = r.y + r.h;
    let x1 = -1;
    let y1 = -1;
    for (let y = r.y; y < r.y + r.h; y++)
      for (let x = r.x; x < r.x + r.w; x++)
        if (rgba[(y * area.w + x) * 4 + 3]) {
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
        }
    return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
  };
  const visit = async (r0: Rect): Promise<void> => {
    const r = crop(r0);
    if (!r) return;
    const px = new Uint8Array(r.w * r.h * 4);
    for (let y = 0; y < r.h; y++) {
      const s = ((r.y + y) * area.w + r.x) * 4;
      px.set(rgba.subarray(s, s + r.w * 4), y * r.w * 4);
    }
    const bytes = await encodePng(px, r.w, r.h);
    if (bytes.byteLength > LIMITS.inlineBlobBytes) {
      // 32 × 32 RGBA is 4 KiB raw, so splitting always ends.
      if (r.w >= r.h) {
        const half = Math.ceil(r.w / 2);
        await visit({ x: r.x, y: r.y, w: half, h: r.h });
        await visit({ x: r.x + half, y: r.y, w: r.w - half, h: r.h });
      } else {
        const half = Math.ceil(r.h / 2);
        await visit({ x: r.x, y: r.y, w: r.w, h: half });
        await visit({ x: r.x, y: r.y + half, w: r.w, h: r.h - half });
      }
      return;
    }
    if (pieces.length >= MAX_FILL_PIECES) throw new FillTooDetailedError();
    const { hash, ref } = await prepareBlob(bytes, "patch");
    const x = area.x + r.x;
    const y = area.y + r.y;
    pieces.push({
      hash,
      ref,
      op: {
        v: 1,
        id: newId(),
        by: meta.author,
        t: now,
        k: "fill",
        bbox: [x, y, r.w, r.h],
        patch: hash,
        at: [x, y],
        params: {
          tolerance: Math.max(0, Math.min(255, meta.tolerance)),
          contiguous: true,
          sampleAll: true,
          gap: Math.max(0, Math.min(64, Math.round(meta.gap ?? 0))),
          aa: meta.soft,
          color: meta.color,
        },
      },
    });
  };
  await visit({ x: 0, y: 0, w: area.w, h: area.h });
  return pieces;
}
