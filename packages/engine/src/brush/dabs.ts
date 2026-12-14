import { bakePressureLut } from "../core/lut";
import { PAPER_GRAIN } from "./grain";
import { CH_PRESSURE, CH_TILT, CH_TIME, CH_TWIST, type DecodedSamples } from "../stroke/smp1";
import type { BrushParams } from "./params";

/**
 * Dab generator (Engine §4.3 steps 5–6): committed samples + brush + seed → dabs. A pure,
 * deterministic function of its inputs, run **incrementally**: the live stroke calls `advance`
 * as samples arrive, replay calls it once with every sample. Both go through the same code in
 * the same order, so they emit identical dabs (live ≡ replay).
 *
 * - Resampling: centripetal Catmull-Rom through the samples, walked by arc length with
 *   spacing = max(0.5 px, spacing × diameter(pressure)). Pressure, tilt and twist interpolate
 *   linearly within a segment. Segment i is emitted once sample i+2 is known (or at the end).
 * - Only IEEE-exact arithmetic and `Math.sqrt` shape positions and sizes; `Math.atan2`
 *   (rotation dynamics) is the one transcendental, and only affects dab angles.
 * - Jitter uses a per-dab PRNG seeded with `seed ^ dabIndex`.
 * - Airbrush time emission uses the committed Δt values, never wall-clock time.
 * - Strokes without a pressure channel (mouse, touch, binary-pressure pens) use pressure 1.0,
 *   unless the brush opts into **velocity dynamics** (`dynamics.velocity`): then a simulated
 *   pressure comes from stroke speed (faster → lighter/thinner, like ink) and a short taper
 *   at the start. Speed is measured from the recorded samples and Δt, segment by segment, so
 *   live and replay match. A real pressure channel always wins over the simulation.
 *
 * Not supported here (the renderer reports such strokes as pending): texture tips and grain.
 */

/** Floats per dab: x, y, radius, roundness, angle (rad), alpha, hardness, colour mix (0–1). */
export const DAB_STRIDE = 8;
/** Extra px around a dab's radius covered by its quad (anti-aliased edge). */
export const DAB_MARGIN = 1;

export class DabList {
  data: Float32Array;
  n = 0;
  minX = Infinity;
  minY = Infinity;
  maxX = -Infinity;
  maxY = -Infinity;
  constructor(capacity = 256) {
    this.data = new Float32Array(capacity * DAB_STRIDE);
  }
  /** Ensures room for one more dab (amortized growth). */
  reserve() {
    if ((this.n + 1) * DAB_STRIDE > this.data.length) {
      const d = new Float32Array(this.data.length * 2);
      d.set(this.data);
      this.data = d;
    }
  }

  /** Counts the dab just written at index `n` and extends the bounds from its stored values. */
  added() {
    const d = this.data;
    const o = this.n * DAB_STRIDE;
    this.n++;
    const ext = d[o + 2] + DAB_MARGIN;
    if (d[o] - ext < this.minX) this.minX = d[o] - ext;
    if (d[o + 1] - ext < this.minY) this.minY = d[o + 1] - ext;
    if (d[o] + ext > this.maxX) this.maxX = d[o] + ext;
    if (d[o + 1] + ext > this.maxY) this.maxY = d[o + 1] + ext;
  }

  /** Appends a dab (convenience; the generator writes in place). */
  push(
    x: number,
    y: number,
    r: number,
    roundness: number,
    angle: number,
    alpha: number,
    hardness: number,
  ) {
    this.reserve();
    const o = this.n * DAB_STRIDE;
    const d = this.data;
    d[o] = x;
    d[o + 1] = y;
    d[o + 2] = r;
    d[o + 3] = roundness;
    d[o + 4] = angle;
    d[o + 5] = alpha;
    d[o + 6] = hardness;
    d[o + 7] = 0;
    this.added();
  }
  clear() {
    this.n = 0;
    this.minX = this.minY = Infinity;
    this.maxX = this.maxY = -Infinity;
  }
  /** Integer canvas-px bounding box [x, y, w, h] covering every dab quad. */
  bbox(): [number, number, number, number] {
    if (this.n === 0) return [0, 0, 0, 0];
    const x = Math.floor(this.minX);
    const y = Math.floor(this.minY);
    return [x, y, Math.ceil(this.maxX) - x, Math.ceil(this.maxY) - y];
  }
}

/** True when dab i's quad intersects the 256² tile at (tx, ty). Shared by live and replay. */
export function dabTouchesTile(d: Float32Array, i: number, tx: number, ty: number, tile: number) {
  const o = i * DAB_STRIDE;
  const ext = d[o + 2] + DAB_MARGIN;
  const x0 = tx * tile;
  const y0 = ty * tile;
  return (
    d[o] + ext > x0 && d[o] - ext < x0 + tile && d[o + 1] + ext > y0 && d[o + 1] - ext < y0 + tile
  );
}

/** Brushes whose every feature this generator renders. Others render as pending. */
export function brushSupported(b: BrushParams): { ok: true } | { ok: false; reason: string } {
  if (b.tip.shape !== "round") return { ok: false, reason: "texture tips (later)" };
  if (b.grain && b.grain.textureId !== PAPER_GRAIN)
    return { ok: false, reason: "grain textures other than paper (later)" };
  return { ok: true };
}

const DEG = Math.PI / 180;
const MIN_PIECE = 0.5; // px: Catmull-Rom segments are walked in pieces about this long
/** Velocity dynamics: speed (canvas px/ms) at which the simulated pressure is halfway down. */
const SPEED_REF = 1.6;
/** How quickly the smoothed speed follows the measured one, per segment (0–1). */
const SPEED_EASE = 0.3;
/** Velocity dynamics: the start taper grows from this pressure to full over the taper length. */
const TAPER_FROM = 0.3;

/** Inline mulberry32 draws, without allocating a closure per dab. */
class Rng {
  private s = 0;
  seed(v: number) {
    this.s = v >>> 0;
  }
  next() {
    let t = (this.s = (this.s + 0x6d2b79f5) | 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
}

export class DabGenerator {
  private seg = 0; // next segment to emit (segment i joins sample i and i+1)
  private carry = 0; // arc length since the last dab
  private timeCarry = 0; // ms since the last time-emitted dab (airbrush)
  private index = 0; // dabs emitted so far (jitter seed)
  private started = false;
  private finished = false;
  private readonly lut: Float32Array;
  private readonly rng = new Rng();
  private readonly interval: number; // ms between airbrush time dabs, or 0
  // Scratch "registers": doubles are passed through fields, not arguments, so V8 doesn't box
  // them on every call (P3: no allocation per input event).
  private f = 0.5;
  private ex = 0.5;
  private ey = 0.5;
  private edx = 0.5;
  private edy = 0.5;
  private pres = 0.5;
  private diam = 0.5;
  // Velocity dynamics state: smoothed speed at the current segment's start and end, the arc
  // length walked so far (start taper), and the arc length at the point being evaluated.
  private vA = 0.5;
  private vB = 0.5;
  private arcBase = 0.5;
  private arc = 0.5;
  private readonly velocity: number; // strength 0–1 (0: off)
  private readonly blendLen: number; // colour blend period in canvas px (0: off)
  private blendArc = 0.5; // arc length between emitted dabs, for the colour blend
  private lastX = 0.5;
  private lastY = 0.5;
  private readonly taper: number; // start taper length in canvas px

  constructor(
    private readonly brush: BrushParams,
    private readonly seed: number,
  ) {
    this.lut = bakePressureLut(brush.dynamics.pressure.curve);
    this.interval = brush.airbrush ? 1000 / brush.airbrush.rate : 0;
    this.velocity = brush.dynamics.velocity?.size ?? 0;
    this.blendLen = brush.dynamics.blend?.length ?? 0;
    this.blendArc = this.lastX = this.lastY = 0;
    this.taper = Math.max(6, brush.size * 2.5);
    this.vA = this.vB = this.arcBase = this.arc = 0;
  }

  get dabCount() {
    return this.index;
  }

  /**
   * Emits the dabs that are final given the samples so far. With `final`, emits the rest (the
   * stroke ended). Returns the number of dabs appended to `out`.
   */
  advance(s: DecodedSamples, final: boolean, out: DabList): number {
    if (this.finished) return 0;
    const before = out.n;
    const n = s.n;
    if (n === 0) return 0;
    if (!this.started && (n >= 3 || final)) {
      this.started = true;
      // The first dab sits on the first sample.
      this.f = 0;
      this.ex = s.x[0];
      this.ey = s.y[0];
      this.edx = n > 1 ? s.x[1] - s.x[0] : 1;
      this.edy = n > 1 ? s.y[1] - s.y[0] : 0;
      this.emit(s, 0, n > 1 ? 1 : 0, out);
    }
    if (!this.started) return 0;
    const last = final ? n - 1 : n - 2; // segments [seg, last) are ready
    while (this.seg < last) this.segment(s, this.seg++, out);
    if (final) this.finished = true;
    return out.n - before;
  }

  /** Sets `pres`: pressure at (i, j, this.f) after the brush curve; 1.0 without a channel. */
  private pressureAt(s: DecodedSamples, i: number, j: number) {
    let p: number;
    if (s.channels & CH_PRESSURE) {
      p = s.pressure![i] + (s.pressure![j] - s.pressure![i]) * this.f;
    } else if (this.velocity > 0) {
      // Simulated pressure: lighter as the stroke speeds up, tapered in at the start.
      const v = this.vA + (this.vB - this.vA) * this.f;
      p = 1 - (this.velocity * v) / (v + SPEED_REF);
      if (this.arc < this.taper) {
        const t = this.arc / this.taper;
        p *= TAPER_FROM + (1 - TAPER_FROM) * t * (2 - t);
      }
    } else {
      this.pres = 1;
      return;
    }
    // sampleLut, inlined: a double returned from a call that V8 doesn't inline is boxed
    // (a heap allocation per dab), which P3 forbids. Same arithmetic, so same results.
    const lut = this.lut;
    const last = lut.length - 1;
    const pos = (p < 0 ? 0 : p > 1 ? 1 : p) * last;
    const k = Math.floor(pos);
    this.pres = k >= last ? lut[last] : lut[k] + (lut[k + 1] - lut[k]) * (pos - k);
  }

  /** Sets `pres` and `diam` at (i, j, this.f). */
  private diameterAt(s: DecodedSamples, i: number, j: number) {
    const b = this.brush;
    const f = this.f;
    this.pressureAt(s, i, j);
    const pp = this.pres;
    let d = b.size * (b.dynamics.pressure.size ? b.minSize + (1 - b.minSize) * pp : 1);
    if (b.dynamics.tilt.size > 0 && s.channels & CH_TILT) {
      const tx = s.tiltX![i] + (s.tiltX![j] - s.tiltX![i]) * f;
      const ty = s.tiltY![i] + (s.tiltY![j] - s.tiltY![i]) * f;
      d *= 1 + b.dynamics.tilt.size * Math.min(1, len2(tx, ty) / 90);
    }
    this.diam = d;
  }

  private segment(s: DecodedSamples, i: number, out: DabList) {
    const n = s.n;
    const i0 = i > 0 ? i - 1 : i;
    const i3 = i + 2 < n ? i + 2 : i + 1;
    const x0 = s.x[i0],
      y0 = s.y[i0],
      x1 = s.x[i],
      y1 = s.y[i];
    const x2 = s.x[i + 1],
      y2 = s.y[i + 1],
      x3 = s.x[i3],
      y3 = s.y[i3];
    const t1 = knot(x0, y0, x1, y1);
    const t2 = t1 + knot(x1, y1, x2, y2);
    const t3 = t2 + knot(x2, y2, x3, y3);
    const chord = len2(x2 - x1, y2 - y1);
    const pieces = Math.min(512, Math.max(1, Math.ceil(chord / MIN_PIECE)));
    let px = x1;
    let py = y1;
    let pf = 0;
    const dt = s.channels & CH_TIME ? s.dt![i + 1] : 0;
    if (this.velocity > 0) {
      // Coalesced events can arrive with Δt≈0: count at least 4 ms per segment.
      const speed = chord / (dt > 4 ? dt : 4);
      this.vB = this.vA + (speed - this.vA) * SPEED_EASE;
    }
    for (let q = 1; q <= pieces; q++) {
      const f = q / pieces;
      const t = t1 + (t2 - t1) * f;
      // Barry–Goldman pyramid for the centripetal Catmull-Rom point at t.
      const a1x = lerpK(x0, x1, 0, t1, t),
        a1y = lerpK(y0, y1, 0, t1, t);
      const a2x = lerpK(x1, x2, t1, t2, t),
        a2y = lerpK(y1, y2, t1, t2, t);
      const a3x = lerpK(x2, x3, t2, t3, t),
        a3y = lerpK(y2, y3, t2, t3, t);
      const b1x = lerpK(a1x, a2x, 0, t2, t),
        b1y = lerpK(a1y, a2y, 0, t2, t);
      const b2x = lerpK(a2x, a3x, t1, t3, t),
        b2y = lerpK(a2y, a3y, t1, t3, t);
      const cx = q === pieces ? x2 : lerpK(b1x, b2x, t1, t2, t);
      const cy = q === pieces ? y2 : lerpK(b1y, b2y, t1, t2, t);
      const len = len2(cx - px, cy - py);
      let pos = 0;
      if (len > 0) {
        for (;;) {
          this.f = pf + (f - pf) * (pos / len);
          this.arc = this.arcBase + pos;
          this.diameterAt(s, i, i + 1);
          const step = Math.max(0.5, this.brush.spacing * this.diam);
          const need = step - this.carry;
          if (pos + need > len) {
            this.carry += len - pos;
            break;
          }
          pos += need;
          this.carry = 0;
          this.arc = this.arcBase + pos;
          const g = pos / len;
          this.f = pf + (f - pf) * g;
          this.ex = px + (cx - px) * g;
          this.ey = py + (cy - py) * g;
          this.edx = cx - px;
          this.edy = cy - py;
          this.emit(s, i, i + 1, out);
        }
      }
      this.arcBase += len;
      px = cx;
      py = cy;
      pf = f;
    }
    this.arc = this.arcBase;
    // Airbrush: extra dabs for time spent on this segment (stationary pens keep spraying).
    if (this.interval > 0 && dt > 0) {
      this.timeCarry += dt;
      while (this.timeCarry >= this.interval) {
        this.timeCarry -= this.interval;
        const ff = 1 - this.timeCarry / dt;
        const fc = ff < 0 ? 0 : ff > 1 ? 1 : ff;
        this.f = fc;
        this.ex = x1 + (x2 - x1) * fc;
        this.ey = y1 + (y2 - y1) * fc;
        this.edx = x2 - x1;
        this.edy = y2 - y1;
        this.emit(s, i, i + 1, out);
      }
    }
    this.vA = this.vB;
  }

  /** Emits one dab at (ex, ey), interpolation f between samples i and j, direction (edx, edy). */
  private emit(s: DecodedSamples, i: number, j: number, out: DabList) {
    const b = this.brush;
    const dyn = b.dynamics;
    const f = this.f;
    let x = this.ex;
    let y = this.ey;
    const dirX = this.edx;
    const dirY = this.edy;
    this.pressureAt(s, i, j);
    const pp = this.pres;
    this.diameterAt(s, i, j);
    let diameter = this.diam;
    let alpha = b.flow * (dyn.pressure.flow ? pp : 1) * (dyn.pressure.opacity ? pp : 1);
    let angle = b.tip.angle * DEG;
    if (dyn.rotation === "direction" && (dirX !== 0 || dirY !== 0)) angle += Math.atan2(dirY, dirX);
    else if (dyn.rotation === "tilt" && s.channels & CH_TILT) {
      const tx = s.tiltX![i] + (s.tiltX![j] - s.tiltX![i]) * f;
      const ty = s.tiltY![i] + (s.tiltY![j] - s.tiltY![i]) * f;
      if (tx !== 0 || ty !== 0) angle += Math.atan2(ty, tx);
    } else if (dyn.rotation === "twist" && s.channels & CH_TWIST) {
      angle += s.twist![i] * DEG;
    }
    const jit = dyn.jitter;
    if (jit.size > 0 || jit.angle > 0 || jit.scatter > 0 || jit.opacity > 0) {
      this.rng.seed(this.seed ^ this.index);
      const r1 = this.rng.next();
      const r2 = this.rng.next();
      const r3 = this.rng.next();
      const r4 = this.rng.next();
      diameter *= Math.max(0, 1 + jit.size * (2 * r1 - 1));
      angle += jit.angle * (2 * r2 - 1) * Math.PI;
      if (jit.scatter > 0) {
        const len = len2(dirX, dirY) || 1;
        const off = jit.scatter * diameter * (2 * r3 - 1);
        x += (-dirY / len) * off;
        y += (dirX / len) * off;
      }
      alpha *= 1 - jit.opacity * r4;
    }
    // Colour blend: 0 = colour, 1 = second colour, gliding back and forth along the stroke.
    let mix = 0;
    if (this.blendLen > 0) {
      if (this.index > 0) this.blendArc += len2(this.ex - this.lastX, this.ey - this.lastY);
      this.lastX = this.ex;
      this.lastY = this.ey;
      const u = (this.blendArc / this.blendLen) % 2;
      const t = u < 1 ? u : 2 - u;
      mix = t * t * (3 - 2 * t);
    }
    let r = diameter / 2;
    // Sub-pixel dabs: clamp to a 1 px radius and scale alpha by the area ratio (no sparkle).
    if (r < 1) {
      alpha *= r * r;
      r = 1;
    }
    this.index++;
    if (alpha <= 0) return;
    // Written in place (not via DabList.push): double arguments would be boxed (P3).
    out.reserve();
    const o = out.n * DAB_STRIDE;
    const d = out.data;
    d[o] = x;
    d[o + 1] = y;
    d[o + 2] = r;
    d[o + 3] = b.tip.roundness;
    d[o + 4] = angle;
    d[o + 5] = alpha > 1 ? 1 : alpha;
    d[o + 6] = b.hardness;
    d[o + 7] = mix;
    out.added();
  }
}

/**
 * √(x² + y²) with only IEEE-exact operations. `Math.hypot`'s precision is engine-specific;
 * dab positions must come out the same in every browser (doc §1 deterministic replay).
 */
function len2(x: number, y: number) {
  return Math.sqrt(x * x + y * y);
}

/** Centripetal knot spacing (alpha 0.5), floored so coincident points don't divide by zero. */
function knot(ax: number, ay: number, bx: number, by: number) {
  return Math.max(1e-4, Math.sqrt(len2(bx - ax, by - ay)));
}

/** Linear interpolation of a and b at knots ta, tb, evaluated at t. */
function lerpK(a: number, b: number, ta: number, tb: number, t: number) {
  const d = tb - ta;
  return d === 0 ? a : a + ((b - a) * (t - ta)) / d;
}

/** Generates every dab of a complete stroke (replay). */
export function generateDabs(
  brush: BrushParams,
  seed: number,
  samples: DecodedSamples,
  out = new DabList(),
) {
  new DabGenerator(brush, seed).advance(samples, true, out);
  return out;
}
