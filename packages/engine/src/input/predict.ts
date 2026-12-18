/**
 * Predicted ink (lower perceived latency): where the pen will probably be when the next frame
 * reaches the screen, so the caller can draw a short temporary tail from the stroke's end to
 * that point. A prediction is never a sample: nothing here is stored, sent or replayed.
 *
 * Two sources, in order of preference:
 * - the browser's own prediction (`PointerEvent.getPredictedEvents()`: Chromium, Firefox 89+,
 *   Safari 18.2+), clamped to a short distance;
 * - otherwise a linear extrapolation from the recent raw samples' smoothed velocity, one frame
 *   ahead at most, and nothing once the pen has stopped.
 *
 * Coordinates are view CSS px (what the pointer events give), times are event timestamps (ms).
 * No allocation per call (P3): state is plain numbers, output goes into a caller's array.
 */

/** The farthest a prediction may lead the last raw sample (CSS px). */
export const PREDICT_MAX_PX = 24;
/** How far ahead the own extrapolation looks (ms): about one 60 Hz frame. */
export const PREDICT_LEAD_MS = 16;
/** Samples further apart than this (ms) mean the pen paused: no extrapolation across it. */
export const PREDICT_STALE_MS = 48;

export class InkPredictor {
  private n = 0;
  private x = 0;
  private y = 0;
  private t = 0;
  private vx = 0; // px per ms
  private vy = 0;

  reset() {
    this.n = 0;
    this.vx = this.vy = 0;
  }

  /** Samples seen since the last reset. */
  get count() {
    return this.n;
  }

  /** The last raw sample (view px). */
  get lastX() {
    return this.x;
  }
  get lastY() {
    return this.y;
  }

  /** One raw sample (view CSS px, event time ms). */
  push(x: number, y: number, t: number) {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(t)) return;
    if (this.n === 0) {
      this.x = x;
      this.y = y;
      this.t = t;
      this.n = 1;
      return;
    }
    const dt = t - this.t;
    if (dt > PREDICT_STALE_MS || dt < 0) {
      // A pause (or a clock going backwards): start the velocity over from here.
      this.vx = this.vy = 0;
      this.x = x;
      this.y = y;
      this.t = t;
      this.n = 1;
      return;
    }
    if (dt >= 0.5) {
      const ix = (x - this.x) / dt;
      const iy = (y - this.y) / dt;
      // Light smoothing: one jittery sample mustn't throw the tail sideways.
      const k = this.n === 1 ? 1 : 0.5;
      this.vx += k * (ix - this.vx);
      this.vy += k * (iy - this.vy);
      this.t = t;
    }
    // Coalesced samples with the same timestamp still move the end point.
    this.x = x;
    this.y = y;
    this.n++;
  }

  /**
   * Extrapolates one frame ahead into `out[0..1]`. False (and `out` untouched) when there is
   * nothing to predict: fewer than two samples, or the pen isn't moving.
   * `now` (ms, same clock as the samples) lets a stale velocity expire.
   */
  extrapolate(out: Float64Array | number[], now = this.t): boolean {
    if (this.n < 2) return false;
    if (now - this.t > PREDICT_STALE_MS) return false;
    const dx = this.vx * PREDICT_LEAD_MS;
    const dy = this.vy * PREDICT_LEAD_MS;
    if (dx * dx + dy * dy < 0.25) return false; // under half a pixel: not moving
    out[0] = this.x + dx;
    out[1] = this.y + dy;
    this.clampInto(out);
    return true;
  }

  /** Uses the browser's predicted point (view px), clamped to PREDICT_MAX_PX. */
  fromPoint(px: number, py: number, out: Float64Array | number[]): boolean {
    if (this.n === 0 || !Number.isFinite(px) || !Number.isFinite(py)) return false;
    out[0] = px;
    out[1] = py;
    this.clampInto(out);
    return true;
  }

  private clampInto(out: Float64Array | number[]) {
    const dx = out[0] - this.x;
    const dy = out[1] - this.y;
    const d = Math.sqrt(dx * dx + dy * dy);
    if (d > PREDICT_MAX_PX) {
      const k = PREDICT_MAX_PX / d;
      out[0] = this.x + dx * k;
      out[1] = this.y + dy * k;
    }
  }
}
