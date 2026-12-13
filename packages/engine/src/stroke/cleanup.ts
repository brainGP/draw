/**
 * Post-stroke cleanup (stroke stabilization, step 2). Runs once on pointerup over the samples
 * the live filter produced (one-euro + lazy string, step 1):
 *
 *   1. Ramer–Douglas–Peucker keeps only the samples that carry the shape: the ones further
 *      than `epsilon` from the line between the kept neighbours. Pressure counts as a third
 *      dimension (scaled by brush size), so a swell in pressure on a straight line survives.
 *   2. A centripetal Catmull–Rom spline through the kept samples is resampled into the final
 *      stroke: smooth curves through every kept point, no overshoot or loops. A sharp turn
 *      (a deliberate corner) stays a corner: the spline is split there.
 *
 * The result is what gets encoded and synced: replay never re-runs this, so every client
 * draws exactly the cleaned stroke. Pure and deterministic; allocates (commit time only).
 */

export type RawSample = {
  x: number;
  y: number;
  pressure: number;
  tiltX: number;
  tiltY: number;
  twist: number;
  t: number;
};

export type CleanupSettings = {
  /** 0 (off) – 1 (strong). */
  strength: number;
  /** View px per canvas px when the stroke was drawn (tolerances are in screen px). */
  viewScale: number;
  /** Brush size, canvas px (weights pressure in the simplification). */
  size: number;
};

/** Screen px of allowed deviation at strength 0 and at strength 1. */
const EPS_MIN = 0.35;
const EPS_MAX = 2.6;
/** Turns sharper than this at a kept point are corners, kept sharp. */
const CORNER = (80 * Math.PI) / 180;
/** Resampling: at most this many screen px between output samples, and this turn per step. */
const STEP_PX = 5;
const STEP_TURN = (8 * Math.PI) / 180;
const MAX_PIECES = 48;

/** The RDP tolerance in canvas px. */
export function cleanupEpsilon(s: CleanupSettings): number {
  const k = clamp01(s.strength);
  return (EPS_MIN + (EPS_MAX - EPS_MIN) * k) / Math.max(1e-6, s.viewScale);
}

/**
 * Indices of the samples RDP keeps (always the first and last). Distances are measured in
 * (x, y, pressure × w). Iterative, so a long stroke can't overflow the stack.
 */
export function simplifyIndices(
  pts: readonly RawSample[],
  epsilon: number,
  pressureWeight = 0,
): number[] {
  const n = pts.length;
  if (n <= 2) return pts.map((_, i) => i);
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const eps2 = epsilon * epsilon;
  const stack: number[] = [0, n - 1];
  while (stack.length) {
    const b = stack.pop()!;
    const a = stack.pop()!;
    if (b - a < 2) continue;
    const A = pts[a];
    const B = pts[b];
    const ax = A.x;
    const ay = A.y;
    const az = A.pressure * pressureWeight;
    const dx = B.x - ax;
    const dy = B.y - ay;
    const dz = B.pressure * pressureWeight - az;
    const len2 = dx * dx + dy * dy + dz * dz;
    let worst = -1;
    let worstD = eps2;
    for (let i = a + 1; i < b; i++) {
      const P = pts[i];
      const px = P.x - ax;
      const py = P.y - ay;
      const pz = P.pressure * pressureWeight - az;
      let d2: number;
      if (len2 === 0) d2 = px * px + py * py + pz * pz;
      else {
        const u = Math.max(0, Math.min(1, (px * dx + py * dy + pz * dz) / len2));
        const ex = px - u * dx;
        const ey = py - u * dy;
        const ez = pz - u * dz;
        d2 = ex * ex + ey * ey + ez * ez;
      }
      if (d2 > worstD) {
        worstD = d2;
        worst = i;
      }
    }
    if (worst < 0) continue;
    keep[worst] = 1;
    stack.push(a, worst, worst, b);
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(i);
  return out;
}

/**
 * The cleaned stroke, or null when there's nothing to do (strength 0, or too few samples to
 * change). Endpoints are kept exactly; times stay increasing.
 */
export function cleanStroke(pts: readonly RawSample[], s: CleanupSettings): RawSample[] | null {
  if (!(s.strength > 0) || pts.length < 3) return null;
  const eps = cleanupEpsilon(s);
  const kept = simplifyIndices(pts, eps, Math.max(4, s.size) * 0.5).map((i) => pts[i]);
  if (kept.length < 2) return null;

  // Where the stroke turns sharply, split the spline (a corner stays a corner).
  const corner = new Uint8Array(kept.length);
  corner[0] = corner[kept.length - 1] = 1;
  for (let i = 1; i < kept.length - 1; i++) {
    const a = Math.atan2(kept[i].y - kept[i - 1].y, kept[i].x - kept[i - 1].x);
    const b = Math.atan2(kept[i + 1].y - kept[i].y, kept[i + 1].x - kept[i].x);
    if (Math.abs(angleDiff(a, b)) > CORNER) corner[i] = 1;
  }

  const step = STEP_PX / Math.max(1e-6, s.viewScale);
  const out: RawSample[] = [kept[0]];
  for (let i = 0; i < kept.length - 1; i++) {
    const p1 = kept[i];
    const p2 = kept[i + 1];
    // Neighbours for the tangents; at an end or a corner, mirror the segment instead.
    const p0 = corner[i] ? mirror(p2, p1) : kept[i - 1];
    const p3 = corner[i + 1] ? mirror(p1, p2) : kept[i + 2];
    const chord = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    const turn =
      Math.abs(angleDiff(heading(p0, p1), heading(p1, p2))) +
      Math.abs(angleDiff(heading(p1, p2), heading(p2, p3)));
    const pieces = Math.min(
      MAX_PIECES,
      Math.max(1, Math.ceil(chord / step), Math.ceil(turn / STEP_TURN)),
    );
    const k = centripetal(p0, p1, p2, p3);
    for (let j = 1; j <= pieces; j++) {
      const u = j / pieces;
      if (j === pieces) {
        out.push(p2);
        break;
      }
      const [x, y] = k(u);
      out.push({
        x,
        y,
        pressure: lerp(p1.pressure, p2.pressure, u),
        tiltX: lerp(p1.tiltX, p2.tiltX, u),
        tiltY: lerp(p1.tiltY, p2.tiltY, u),
        twist: lerpAngleDeg(p1.twist, p2.twist, u),
        t: lerp(p1.t, p2.t, u),
      });
    }
  }
  return out;
}

/** A centripetal Catmull–Rom segment from p1 to p2 (Barry–Goldman), u in [0, 1]. */
function centripetal(p0: RawSample, p1: RawSample, p2: RawSample, p3: RawSample) {
  const knot = (a: RawSample, b: RawSample) =>
    Math.max(1e-4, Math.sqrt(Math.hypot(b.x - a.x, b.y - a.y)));
  const t0 = 0;
  const t1 = t0 + knot(p0, p1);
  const t2 = t1 + knot(p1, p2);
  const t3 = t2 + knot(p2, p3);
  return (u: number): [number, number] => {
    const t = t1 + (t2 - t1) * u;
    const ip = (a: RawSample, b: RawSample, ta: number, tb: number) => {
      const w = (t - ta) / (tb - ta);
      return [a.x + (b.x - a.x) * w, a.y + (b.y - a.y) * w] as const;
    };
    const A1 = ip(p0, p1, t0, t1);
    const A2 = ip(p1, p2, t1, t2);
    const A3 = ip(p2, p3, t2, t3);
    const w12 = (t - t0) / (t2 - t0);
    const B1x = A1[0] + (A2[0] - A1[0]) * w12;
    const B1y = A1[1] + (A2[1] - A1[1]) * w12;
    const w23 = (t - t1) / (t3 - t1);
    const B2x = A2[0] + (A3[0] - A2[0]) * w23;
    const B2y = A2[1] + (A3[1] - A2[1]) * w23;
    const w = (t - t1) / (t2 - t1);
    return [B1x + (B2x - B1x) * w, B1y + (B2y - B1y) * w];
  };
}

const mirror = (about: RawSample, p: RawSample): RawSample => ({
  ...p,
  x: 2 * p.x - about.x,
  y: 2 * p.y - about.y,
});
const heading = (a: RawSample, b: RawSample) => Math.atan2(b.y - a.y, b.x - a.x);
function angleDiff(a: number, b: number) {
  let d = b - a;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  return d;
}
const lerp = (a: number, b: number, u: number) => a + (b - a) * u;
function lerpAngleDeg(a: number, b: number, u: number) {
  let d = b - a;
  while (d > 180) d -= 360;
  while (d < -180) d += 360;
  return (((a + d * u) % 360) + 360) % 360;
}
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
