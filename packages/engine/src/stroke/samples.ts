import {
  MAX_SAMPLES_PER_OP,
  CH_PRESSURE,
  CH_TILT,
  CH_TIME,
  CH_TWIST,
  COORD_SCALE,
  PRESSURE_MAX,
  type DecodedSamples,
} from "./smp1";

/**
 * A growable struct-of-arrays sample buffer holding **exactly** the values SMP1 decoding
 * produces (1/8 px, 10-bit pressure as float32, int8 tilt, twist, uint16 dt). The live stroke
 * feeds dabs from this buffer and replay feeds them from `decodeSamples`, so both paths see
 * identical numbers: that is what makes live ≡ replay bit-exact (Engine R2-1).
 *
 * Appending never allocates while capacity lasts (P3: zero allocations in steady state).
 */
export class SampleBuffer implements DecodedSamples {
  n = 0;
  x: Float64Array;
  y: Float64Array;
  pressure?: Float32Array;
  tiltX?: Int8Array;
  tiltY?: Int8Array;
  twist?: Uint16Array;
  dt?: Uint16Array;
  /** Raw (unquantized) timestamps, needed to quantize dt exactly like the encoder. */
  private rawT: Float64Array;
  /** Raw filtered values, kept for encoding at commit (the encoder quantizes them itself). */
  private raw: Float64Array;
  private readonly slot = new Float64Array(SLOT);

  constructor(
    readonly channels: number,
    capacity = 1024,
  ) {
    this.x = new Float64Array(capacity);
    this.y = new Float64Array(capacity);
    if (channels & CH_PRESSURE) this.pressure = new Float32Array(capacity);
    if (channels & CH_TILT) {
      this.tiltX = new Int8Array(capacity);
      this.tiltY = new Int8Array(capacity);
    }
    if (channels & CH_TWIST) this.twist = new Uint16Array(capacity);
    if (channels & CH_TIME) this.dt = new Uint16Array(capacity);
    this.rawT = new Float64Array(capacity);
    this.raw = new Float64Array(capacity * RAW_STRIDE);
  }

  get capacity() {
    return this.x.length;
  }

  private grow() {
    const cap = this.capacity * 2;
    const g = <T extends Float64Array | Float32Array | Int8Array | Uint16Array>(
      a: T,
      n = cap,
    ): T => {
      const b = new (a.constructor as new (n: number) => T)(n);
      b.set(a);
      return b;
    };
    this.x = g(this.x);
    this.y = g(this.y);
    if (this.pressure) this.pressure = g(this.pressure);
    if (this.tiltX) this.tiltX = g(this.tiltX);
    if (this.tiltY) this.tiltY = g(this.tiltY);
    if (this.twist) this.twist = g(this.twist);
    if (this.dt) this.dt = g(this.dt);
    this.rawT = g(this.rawT);
    this.raw = g(this.raw, cap * RAW_STRIDE);
  }

  /** Appends one filtered sample (canvas px; pressure 0–1; tilt/twist degrees; t ms). */
  push(
    x: number,
    y: number,
    pressure: number,
    tiltX: number,
    tiltY: number,
    twist: number,
    t: number,
  ) {
    const v = this.slot;
    v[0] = x;
    v[1] = y;
    v[2] = pressure;
    v[3] = tiltX;
    v[4] = tiltY;
    v[5] = twist;
    v[6] = t;
    this.pushSlot(v);
  }

  /**
   * Appends the sample in `v` = [x, y, pressure, tiltX, tiltY, twist, t]. The hot path passes
   * samples in preallocated Float64Arrays rather than as arguments: V8 boxes doubles passed to
   * calls it doesn't inline, which would allocate on every input event (P3).
   */
  pushSlot(v: Float64Array) {
    const x = v[0];
    const y = v[1];
    const pressure = v[2];
    const tiltX = v[3];
    const tiltY = v[4];
    const twist = v[5];
    const t = v[6];
    if (this.n === this.capacity) this.grow();
    const i = this.n;
    const r = i * RAW_STRIDE;
    this.raw[r] = x;
    this.raw[r + 1] = y;
    this.raw[r + 2] = pressure;
    this.raw[r + 3] = tiltX;
    this.raw[r + 4] = tiltY;
    this.raw[r + 5] = twist;
    // `+ 0` turns −0 into +0: decoding sums integers and never yields −0 (atan2 tells them apart).
    this.x[i] = Math.round(x * COORD_SCALE) / COORD_SCALE + 0;
    this.y[i] = Math.round(y * COORD_SCALE) / COORD_SCALE + 0;
    if (this.pressure)
      this.pressure[i] = Math.round(clamp(pressure, 0, 1) * PRESSURE_MAX) / PRESSURE_MAX + 0;
    if (this.tiltX) {
      this.tiltX[i] = Math.round(clamp(tiltX, -90, 90));
      this.tiltY![i] = Math.round(clamp(tiltY, -90, 90));
    }
    if (this.twist) this.twist[i] = ((Math.round(twist) % 360) + 360) % 360;
    // dt is 0 at the start of every op: a long stroke is split into continuation ops every
    // MAX_SAMPLES_PER_OP samples and SMP1 can't store the gap, so live matches replay exactly.
    if (this.dt)
      this.dt[i] =
        i % MAX_SAMPLES_PER_OP === 0 ? 0 : clamp(Math.round(t - this.rawT[i - 1]), 0, 65_535);
    this.rawT[i] = t;
    this.n = i + 1;
  }

  /** The raw filtered samples [from, to) for `encodeSamples` (allocates; commit time only). */
  rawSamples(from = 0, to = this.n) {
    const out = [];
    for (let i = from; i < to; i++) {
      const r = i * RAW_STRIDE;
      out.push({
        x: this.raw[r],
        y: this.raw[r + 1],
        pressure: this.raw[r + 2],
        tiltX: this.raw[r + 3],
        tiltY: this.raw[r + 4],
        twist: this.raw[r + 5],
        t: this.rawT[i],
      });
    }
    return out;
  }

  reset() {
    this.n = 0;
  }
}

const RAW_STRIDE = 6;
/** Sample slot layout: x, y, pressure, tiltX, tiltY, twist, t. */
export const SLOT = 7;
const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/** Concatenates decoded sample runs (continuation ops, doc §4.2) into one buffer view. */
export function concatSamples(parts: readonly DecodedSamples[]): DecodedSamples {
  if (parts.length === 1) return parts[0];
  const channels = parts[0].channels;
  const n = parts.reduce((s, p) => s + p.n, 0);
  const out: DecodedSamples = { n, channels, x: new Float64Array(n), y: new Float64Array(n) };
  if (channels & CH_PRESSURE) out.pressure = new Float32Array(n);
  if (channels & CH_TILT) {
    out.tiltX = new Int8Array(n);
    out.tiltY = new Int8Array(n);
  }
  if (channels & CH_TWIST) out.twist = new Uint16Array(n);
  if (channels & CH_TIME) out.dt = new Uint16Array(n);
  let o = 0;
  for (const p of parts) {
    out.x.set(p.x.subarray(0, p.n), o);
    out.y.set(p.y.subarray(0, p.n), o);
    if (out.pressure) out.pressure.set(p.pressure!.subarray(0, p.n), o);
    if (out.tiltX) {
      out.tiltX.set(p.tiltX!.subarray(0, p.n), o);
      out.tiltY!.set(p.tiltY!.subarray(0, p.n), o);
    }
    if (out.twist) out.twist.set(p.twist!.subarray(0, p.n), o);
    if (out.dt) out.dt.set(p.dt!.subarray(0, p.n), o);
    o += p.n;
  }
  return out;
}
