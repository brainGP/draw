import { SLOT, type SampleBuffer } from "./samples";

/**
 * Live input filtering (Engine §4.3 steps 1–4): drop bad samples → one-euro smoothing on
 * position, a light filter on pressure → lazy ("pulled string") stabilizer → append to the
 * committed path. Runs on the main thread per input sample, so it keeps all state in plain
 * numbers and never allocates (P3).
 *
 * The OUTPUT of this filter is what gets committed (R2-1); replay never re-runs it, so the
 * stabilizer radius being in screen px (zoom-dependent) can't make replays differ.
 *
 * The window stabilizer is Phase 4 (plan §3); a brush asking for it uses the lazy one here.
 */

/** One-euro filter (Casiez et al. 2012) on one scalar. */
class OneEuro {
  private x = 0;
  private dx = 0;
  private t = -1;
  constructor(
    public minCutoff: number,
    public beta: number,
    private readonly dCutoff = 1,
  ) {}
  reset() {
    this.t = -1;
  }
  private static alpha(cutoff: number, dt: number) {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / dt);
  }
  filter(v: number, tMs: number): number {
    if (this.t < 0) {
      this.t = tMs;
      this.x = v;
      this.dx = 0;
      return v;
    }
    const dt = Math.max(1e-3, (tMs - this.t) / 1000);
    this.t = tMs;
    const d = (v - this.x) / dt;
    this.dx += OneEuro.alpha(this.dCutoff, dt) * (d - this.dx);
    const cutoff = this.minCutoff + this.beta * Math.abs(this.dx);
    this.x += OneEuro.alpha(cutoff, dt) * (v - this.x);
    return this.x;
  }
}

/** Screen px of string length at stabilization 1. */
export const MAX_STABILIZER_PX = 40;
/** Catch-up tail step on pointerup, canvas px. */
const CATCHUP_STEP = 2;
/** A tail shorter than this (canvas px) isn't drawn: it can't show and only adds a sample. */
const MIN_CATCHUP = 0.05;

export type FilterSettings = {
  /** 0–1 (BrushParams.smoothing). */
  smoothing: number;
  /** 0–1 (BrushParams.stabilization). */
  stabilization: number;
  /** View px per canvas px at the time of drawing (the string length is in screen px). */
  viewScale: number;
};

export class StrokeFilter {
  private readonly fx = new OneEuro(1, 0.007);
  private readonly fy = new OneEuro(1, 0.007);
  private smoothing = 0;
  private radius = 0; // canvas px
  private started = false;
  private lastRawT = 0;
  private lastRawX = 0;
  private lastRawY = 0;
  private lastRawP = 0;
  private lastRawTiltX = 0;
  private lastRawTiltY = 0;
  private lastRawTwist = 0;
  // Stabilized brush position and last values (for catch-up).
  private bx = 0;
  private by = 0;
  private p = 0;
  private penP = 0;
  private tx = 0;
  private ty = 0;
  private tw = 0;
  private t = 0;
  dropped = 0;
  private readonly in = new Float64Array(SLOT);
  private readonly out = new Float64Array(SLOT);

  begin(s: FilterSettings) {
    this.smoothing = clamp01(s.smoothing);
    // smoothing 0 → passthrough; 1 → heavy (low cutoff).
    this.fx.minCutoff = this.fy.minCutoff = 12 - 11.5 * this.smoothing;
    this.fx.reset();
    this.fy.reset();
    this.radius = (clamp01(s.stabilization) * MAX_STABILIZER_PX) / Math.max(1e-6, s.viewScale);
    this.started = false;
    this.dropped = 0;
  }

  /** Feeds one raw sample (canvas px). See `pushSlot`. */
  push(
    out: SampleBuffer,
    x: number,
    y: number,
    pressure: number,
    tiltX: number,
    tiltY: number,
    twist: number,
    t: number,
  ): boolean {
    const v = this.in;
    v[0] = x;
    v[1] = y;
    v[2] = pressure;
    v[3] = tiltX;
    v[4] = tiltY;
    v[5] = twist;
    v[6] = t;
    return this.pushSlot(out, v);
  }

  /**
   * Feeds one raw sample `v` = [x, y, pressure, tiltX, tiltY, twist, t] (canvas px). Appends 0
   * or 1 filtered samples to `out`; returns true when one was appended. Allocation-free.
   */
  pushSlot(out: SampleBuffer, v: Float64Array): boolean {
    const x = v[0];
    const y = v[1];
    const pressure = v[2];
    const t = v[6];
    if (
      !Number.isFinite(x) ||
      !Number.isFinite(y) ||
      !Number.isFinite(t) ||
      !Number.isFinite(pressure) ||
      !Number.isFinite(v[3]) ||
      !Number.isFinite(v[4]) ||
      !Number.isFinite(v[5])
    ) {
      this.dropped++;
      return false;
    }
    if (this.started) {
      // Non-monotonic or exact duplicate samples (seen on some drivers) are dropped.
      if (
        t < this.lastRawT ||
        (t === this.lastRawT &&
          x === this.lastRawX &&
          y === this.lastRawY &&
          pressure === this.lastRawP &&
          v[3] === this.lastRawTiltX &&
          v[4] === this.lastRawTiltY &&
          v[5] === this.lastRawTwist)
      ) {
        this.dropped++;
        return false;
      }
    }
    // A channel-only change must survive the spatial stabilizer too. Keep its
    // position at the stabilized brush; it must not pull the string forward.
    const stationaryChannelsChanged =
      this.started &&
      x === this.lastRawX &&
      y === this.lastRawY &&
      (pressure !== this.lastRawP ||
        v[3] !== this.lastRawTiltX ||
        v[4] !== this.lastRawTiltY ||
        v[5] !== this.lastRawTwist);
    this.lastRawT = t;
    this.lastRawX = x;
    this.lastRawY = y;
    this.lastRawP = pressure;
    this.lastRawTiltX = v[3];
    this.lastRawTiltY = v[4];
    this.lastRawTwist = v[5];
    const sx = this.smoothing > 0 ? this.fx.filter(x, t) : x;
    const sy = this.smoothing > 0 ? this.fy.filter(y, t) : y;
    // Light pressure filter: driver pressure is jittery at low force.
    const a = 1 - 0.5 * this.smoothing;
    this.p = this.started ? this.p + a * (pressure - this.p) : pressure;
    this.penP = this.p;
    this.tx = v[3];
    this.ty = v[4];
    this.tw = v[5];
    this.t = t;
    if (!this.started) {
      this.started = true;
      this.bx = sx;
      this.by = sy;
      this.emit(out, sx, sy);
      return true;
    }
    if (this.radius > 0) {
      const dx = sx - this.bx;
      const dy = sy - this.by;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d <= this.radius) {
        if (!stationaryChannelsChanged) return false;
        this.emit(out, this.bx, this.by);
        return true;
      }
      const k = 1 - this.radius / d;
      this.bx += dx * k;
      this.by += dy * k;
    } else {
      this.bx = sx;
      this.by = sy;
    }
    this.emit(out, this.bx, this.by);
    return true;
  }

  /** Appends (x, y) with the current pressure/tilt/twist/time. Callers pass fields or locals of
   *  an inlined frame; `finish` (pointerup, not the hot path) is the only other caller. */
  private emit(out: SampleBuffer, x: number, y: number) {
    const o = this.out;
    o[0] = x;
    o[1] = y;
    o[2] = this.p;
    o[3] = this.tx;
    o[4] = this.ty;
    o[5] = this.tw;
    o[6] = this.t;
    out.pushSlot(o);
  }

  /**
   * On pointerup: the brush catches up to where the pen actually lifted (Engine §4.3 step 3).
   * Both the stabilizer's string and the one-euro smoothing leave the brush behind the pen, so
   * the tail runs to the last raw sample, not the filtered one: a quick flick with smoothing on
   * otherwise ended a few px short of where it was drawn.
   */
  finish(out: SampleBuffer) {
    if (!this.started) return;
    const dx = this.lastRawX - this.bx;
    const dy = this.lastRawY - this.by;
    const d = Math.sqrt(dx * dx + dy * dy);
    if (d < MIN_CATCHUP) return;
    const steps = Math.ceil(d / CATCHUP_STEP);
    for (let i = 1; i <= steps; i++) {
      const f = i / steps;
      this.p = this.penP;
      this.emit(out, this.bx + dx * f, this.by + dy * f);
    }
    this.bx = this.lastRawX;
    this.by = this.lastRawY;
  }
}

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
