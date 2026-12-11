import { ByteReader, ByteWriter } from "./varint";

/**
 * SMP1 stroke-sample codec (docs/DRAWING_DOCUMENT_FORMAT.md §4.2).
 *
 * Inputs are the *filtered* samples in canvas px (R2-1): never screen px, never zoom- or
 * DPR-dependent. Optional channels are written only when the caller declares them, and a
 * declared channel must be present on every sample: the codec never invents pressure, tilt,
 * twist or time.
 */

export const SMP1_FORMAT = 1;
export const CH_PRESSURE = 0x01;
export const CH_TILT = 0x02;
export const CH_TWIST = 0x04;
export const CH_TIME = 0x08;
const KNOWN_CHANNELS = CH_PRESSURE | CH_TILT | CH_TWIST | CH_TIME;

export const MAX_SAMPLES_PER_OP = 65_535;
/** Coordinates are stored in 1/8 canvas px. */
export const COORD_SCALE = 8;
export const PRESSURE_MAX = 1023;
const DT_MAX = 65_535;

export type StrokeSample = {
  x: number; // canvas px
  y: number;
  pressure?: number; // 0–1, real device value only
  tiltX?: number; // degrees, −90…90
  tiltY?: number;
  twist?: number; // degrees, 0–359
  t?: number; // ms (any monotonic clock; only deltas are stored)
};

export type Channels = { pressure?: boolean; tilt?: boolean; twist?: boolean; time?: boolean };

/** Decoded samples, struct-of-arrays, already de-quantized. */
export type DecodedSamples = {
  n: number;
  channels: number;
  x: Float64Array; // canvas px (multiples of 1/8)
  y: Float64Array;
  pressure?: Float32Array; // 0–1 (multiples of 1/1023)
  tiltX?: Int8Array;
  tiltY?: Int8Array;
  twist?: Uint16Array;
  dt?: Uint16Array; // ms between sample i−1 and i (dt[0] = 0)
};

export class SampleCodecError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SampleCodecError";
  }
}

export function channelMask(c: Channels): number {
  return (
    (c.pressure ? CH_PRESSURE : 0) |
    (c.tilt ? CH_TILT : 0) |
    (c.twist ? CH_TWIST : 0) |
    (c.time ? CH_TIME : 0)
  );
}

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const wrap180 = (d: number) => ((((d + 180) % 360) + 360) % 360) - 180;

function required(s: StrokeSample, key: keyof StrokeSample, i: number): number {
  const v = s[key];
  if (typeof v !== "number" || !Number.isFinite(v)) {
    throw new SampleCodecError(
      `sample ${i}: channel "${key}" declared but missing (values are never invented)`,
    );
  }
  return v;
}

/** Quantizes and encodes samples. Throws SampleCodecError on invalid input. */
export function encodeSamples(
  samples: readonly StrokeSample[],
  channels: Channels = {},
): Uint8Array {
  const n = samples.length;
  if (n < 1 || n > MAX_SAMPLES_PER_OP) {
    throw new SampleCodecError(
      `sample count ${n} outside 1…${MAX_SAMPLES_PER_OP} (split long strokes)`,
    );
  }
  const mask = channelMask(channels);
  const w = new ByteWriter();
  w.u8(SMP1_FORMAT);
  w.u8(mask);
  w.uvar(n);

  const qx = new Array<number>(n);
  const qy = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    qx[i] = Math.round(required(samples[i], "x", i) * COORD_SCALE);
    qy[i] = Math.round(required(samples[i], "y", i) * COORD_SCALE);
  }
  w.zvar(qx[0]);
  w.zvar(qy[0]);
  for (let i = 1; i < n; i++) w.zvar(qx[i] - qx[i - 1]);
  for (let i = 1; i < n; i++) w.zvar(qy[i] - qy[i - 1]);

  if (mask & CH_PRESSURE) {
    const q = samples.map((s, i) =>
      Math.round(clamp(required(s, "pressure", i), 0, 1) * PRESSURE_MAX),
    );
    w.u16(q[0]);
    for (let i = 1; i < n; i++) w.zvar(q[i] - q[i - 1]);
  }
  if (mask & CH_TILT) {
    const tx = samples.map((s, i) => Math.round(clamp(required(s, "tiltX", i), -90, 90)));
    const ty = samples.map((s, i) => Math.round(clamp(required(s, "tiltY", i), -90, 90)));
    w.u8(tx[0] & 0xff);
    w.u8(ty[0] & 0xff);
    for (let i = 1; i < n; i++) w.zvar(tx[i] - tx[i - 1]);
    for (let i = 1; i < n; i++) w.zvar(ty[i] - ty[i - 1]);
  }
  if (mask & CH_TWIST) {
    const tw = samples.map((s, i) => ((Math.round(required(s, "twist", i)) % 360) + 360) % 360);
    w.u16(tw[0]);
    for (let i = 1; i < n; i++) w.zvar(wrap180(tw[i] - tw[i - 1]));
  }
  if (mask & CH_TIME) {
    const t = samples.map((s, i) => required(s, "t", i));
    for (let i = 1; i < n; i++) w.uvar(clamp(Math.round(t[i] - t[i - 1]), 0, DT_MAX));
  }
  return w.bytes();
}

/** Decodes SMP1 bytes. Rejects unknown formats/channels, truncation and trailing bytes. */
export function decodeSamples(bytes: Uint8Array): DecodedSamples {
  try {
    const r = new ByteReader(bytes);
    const format = r.u8();
    if (format !== SMP1_FORMAT) throw new SampleCodecError(`unknown sample format ${format}`);
    const mask = r.u8();
    if (mask & ~KNOWN_CHANNELS)
      throw new SampleCodecError(`unknown channels 0x${mask.toString(16)}`);
    const n = r.uvar();
    if (n < 1 || n > MAX_SAMPLES_PER_OP) throw new SampleCodecError(`bad sample count ${n}`);

    const x = new Float64Array(n);
    const y = new Float64Array(n);
    let qx = r.zvar();
    let qy = r.zvar();
    const dxs = new Array<number>(n - 1);
    for (let i = 0; i < n - 1; i++) dxs[i] = r.zvar();
    x[0] = qx / COORD_SCALE;
    for (let i = 1; i < n; i++) x[i] = (qx += dxs[i - 1]) / COORD_SCALE;
    y[0] = qy / COORD_SCALE;
    for (let i = 1; i < n; i++) y[i] = (qy += r.zvar()) / COORD_SCALE;

    const out: DecodedSamples = { n, channels: mask, x, y };
    if (mask & CH_PRESSURE) {
      const p = new Float32Array(n);
      let q = r.u16();
      if (q > PRESSURE_MAX) throw new SampleCodecError("pressure out of range");
      p[0] = q / PRESSURE_MAX;
      for (let i = 1; i < n; i++) {
        q += r.zvar();
        if (q < 0 || q > PRESSURE_MAX) throw new SampleCodecError("pressure out of range");
        p[i] = q / PRESSURE_MAX;
      }
      out.pressure = p;
    }
    if (mask & CH_TILT) {
      const tx = new Int8Array(n);
      const ty = new Int8Array(n);
      tx[0] = (r.u8() << 24) >> 24;
      ty[0] = (r.u8() << 24) >> 24;
      const tilt = (prev: number) => {
        const v = prev + r.zvar();
        if (v < -90 || v > 90) throw new SampleCodecError("tilt out of range");
        return v;
      };
      if (Math.abs(tx[0]) > 90 || Math.abs(ty[0]) > 90)
        throw new SampleCodecError("tilt out of range");
      for (let i = 1; i < n; i++) tx[i] = tilt(tx[i - 1]);
      for (let i = 1; i < n; i++) ty[i] = tilt(ty[i - 1]);
      out.tiltX = tx;
      out.tiltY = ty;
    }
    if (mask & CH_TWIST) {
      const tw = new Uint16Array(n);
      tw[0] = r.u16();
      if (tw[0] > 359) throw new SampleCodecError("twist out of range");
      for (let i = 1; i < n; i++) tw[i] = (((tw[i - 1] + r.zvar()) % 360) + 360) % 360;
      out.twist = tw;
    }
    if (mask & CH_TIME) {
      const dt = new Uint16Array(n);
      for (let i = 1; i < n; i++) {
        const v = r.uvar();
        if (v > DT_MAX) throw new SampleCodecError("time delta out of range");
        dt[i] = v;
      }
      out.dt = dt;
    }
    if (!r.done) throw new SampleCodecError("trailing bytes");
    return out;
  } catch (err) {
    if (err instanceof SampleCodecError) throw err;
    throw new SampleCodecError(err instanceof Error ? err.message : String(err));
  }
}

/** Reads only the header (format, channels, n) without decoding: cheap validation. */
export function peekSamplesHeader(bytes: Uint8Array): { channels: number; n: number } {
  const r = new ByteReader(bytes);
  try {
    if (r.u8() !== SMP1_FORMAT) throw new SampleCodecError("unknown sample format");
    const channels = r.u8();
    return { channels, n: r.uvar() };
  } catch (err) {
    if (err instanceof SampleCodecError) throw err;
    throw new SampleCodecError(err instanceof Error ? err.message : String(err));
  }
}
