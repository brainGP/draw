/**
 * Pressure curve LUT (Engine §4.4): the cubic Bézier (0,0)–(x1,y1)–(x2,y2)–(1,1) baked into a
 * 256-entry Float32Array; lookups interpolate linearly. x1 and x2 are clamped to [0,1] so the
 * curve is a function of x. Pure and deterministic.
 */
export type PressureCurve = readonly [x1: number, y1: number, x2: number, y2: number];

export const LUT_SIZE = 256;
export const LINEAR_CURVE: PressureCurve = [0.25, 0.25, 0.75, 0.75];

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

function bezier1(p1: number, p2: number, t: number) {
  const u = 1 - t;
  return 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t;
}

/** Bakes the curve. For each entry, solves x(t) = i/255 by bisection (x(t) is monotonic). */
export function bakePressureLut(curve: PressureCurve, size = LUT_SIZE): Float32Array {
  const [x1, y1, x2, y2] = [clamp01(curve[0]), curve[1], clamp01(curve[2]), curve[3]];
  const lut = new Float32Array(size);
  for (let i = 0; i < size; i++) {
    const x = i / (size - 1);
    let lo = 0;
    let hi = 1;
    for (let k = 0; k < 40; k++) {
      const mid = (lo + hi) / 2;
      if (bezier1(x1, x2, mid) < x) lo = mid;
      else hi = mid;
    }
    lut[i] = clamp01(bezier1(y1, y2, (lo + hi) / 2));
  }
  lut[0] = 0;
  lut[size - 1] = 1;
  return lut;
}

/** Looks up a pressure in [0,1] with linear interpolation between LUT entries. */
export function sampleLut(lut: Float32Array, x: number): number {
  const pos = clamp01(x) * (lut.length - 1);
  const i = Math.floor(pos);
  if (i >= lut.length - 1) return lut[lut.length - 1];
  const f = pos - i;
  return lut[i] + (lut[i + 1] - lut[i]) * f;
}
