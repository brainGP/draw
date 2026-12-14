/**
 * Paper grain (brush `grain` with textureId "paper"): a fixed, procedural tooth on the
 * canvas, the same under every dab of every stroke. Grainy brushes (pencils, charcoal,
 * crayon) multiply each dab's coverage by it, so graphite catches the paper's high points
 * and the texture stays put however big the brush is, instead of each round dab showing as
 * its own circle. Pure integer hashing + bilinear value noise: the dab shader (dab.frag)
 * computes exactly this per fragment; this copy is the CPU reference's.
 */
export const PAPER_GRAIN = "paper";

function hash(cx: number, cy: number): number {
  let h = Math.imul(cx, 0x8da6b343) ^ Math.imul(cy, 0xd8163841);
  h ^= h >>> 13;
  h = Math.imul(h, 0x5bd1e995);
  h ^= h >>> 15;
  return (h & 0xffff) / 65535;
}

function noise(qx: number, qy: number): number {
  const ix = Math.floor(qx);
  const iy = Math.floor(qy);
  const fx = qx - ix;
  const fy = qy - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = hash(ix, iy);
  const b = hash(ix + 1, iy);
  const c = hash(ix, iy + 1);
  const d = hash(ix + 1, iy + 1);
  const top = a + (b - a) * ux;
  const bottom = c + (d - c) * ux;
  return top + (bottom - top) * uy;
}

const smooth = (e0: number, e1: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/** The paper's height (0 = a pit, 1 = a peak) at canvas point (x, y), cells `scale` px. */
export function paperGrain(x: number, y: number, scale: number): number {
  const qx = x / scale;
  const qy = y / scale;
  const n = 0.6 * noise(qx, qy) + 0.4 * noise(qx * 2.31 + 37, qy * 2.31 + 11);
  return smooth(0.18, 0.82, n);
}

/** Thin lines keep most of their body: a 1–4 px radius dab gets 35–100 % of the grain. */
export function grainDepth(depth: number, radius: number): number {
  return depth * Math.min(1, Math.max(0.35, (radius - 1) / 3));
}

/** How much of a dab's coverage lands at (x, y): 1 − depth × (1 − grain). */
export function grainFactor(x: number, y: number, scale: number, depth: number): number {
  return depth > 0 ? 1 - depth * (1 - paperGrain(x, y, scale)) : 1;
}
