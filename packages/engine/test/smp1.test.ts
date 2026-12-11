import { describe, expect, it } from "vitest";
import {
  CH_PRESSURE,
  CH_TILT,
  CH_TIME,
  CH_TWIST,
  decodeSamples,
  encodeSamples,
  MAX_SAMPLES_PER_OP,
  peekSamplesHeader,
  SampleCodecError,
  type StrokeSample,
} from "../src/stroke/smp1";
import { trace } from "./fixtures/traces";

describe("SMP1 round trip", () => {
  it("mouse stroke: positions survive within the 1/8 px quantum, no other channels appear", () => {
    const s = trace(200);
    const d = decodeSamples(encodeSamples(s));
    expect(d.n).toBe(200);
    expect(d.channels).toBe(0);
    for (let i = 0; i < 200; i++) {
      expect(Math.abs(d.x[i] - s[i].x)).toBeLessThanOrEqual(1 / 16);
      expect(Math.abs(d.y[i] - s[i].y)).toBeLessThanOrEqual(1 / 16);
    }
    // Never fabricated: channels the caller didn't declare don't exist after decoding.
    expect(d.pressure).toBeUndefined();
    expect(d.tiltX).toBeUndefined();
    expect(d.twist).toBeUndefined();
    expect(d.dt).toBeUndefined();
  });

  it("pen stroke with every channel", () => {
    const s = trace(300, { pressure: true, tilt: true, time: true }).map((p, i) => ({
      ...p,
      twist: (i * 7) % 360,
    }));
    const d = decodeSamples(
      encodeSamples(s, { pressure: true, tilt: true, twist: true, time: true }),
    );
    expect(d.channels).toBe(CH_PRESSURE | CH_TILT | CH_TWIST | CH_TIME);
    for (let i = 0; i < s.length; i++) {
      expect(Math.abs(d.pressure![i] - s[i].pressure!)).toBeLessThanOrEqual(0.5 / 1023 + 1e-6);
      expect(d.tiltX![i]).toBe(s[i].tiltX);
      expect(d.tiltY![i]).toBe(s[i].tiltY);
      expect(d.twist![i]).toBe(s[i].twist);
      if (i > 0) expect(d.dt![i]).toBe(Math.round(s[i].t! - s[i - 1].t!));
    }
    expect(d.dt![0]).toBe(0);
  });

  it("re-encoding decoded samples is byte-identical (stable quantization)", () => {
    const s = trace(150, { pressure: true });
    const a = encodeSamples(s, { pressure: true });
    const d = decodeSamples(a);
    const again = Array.from({ length: d.n }, (_, i) => ({
      x: d.x[i],
      y: d.y[i],
      pressure: d.pressure![i],
    }));
    expect(encodeSamples(again, { pressure: true })).toEqual(a);
  });

  it("handles edge values: negative coordinates, single sample, twist wrap, clamping", () => {
    const s: StrokeSample[] = [
      { x: -20.5, y: 8191.875, pressure: 0, tiltX: -90, tiltY: 90, twist: 359, t: 0 },
      { x: -20.5, y: 8191.875, pressure: 1, tiltX: 90, tiltY: -90, twist: 1, t: 100_000 },
      { x: 3, y: 4, pressure: 1.7, tiltX: 120, tiltY: -120, twist: -1, t: 50 },
    ];
    const d = decodeSamples(
      encodeSamples(s, { pressure: true, tilt: true, twist: true, time: true }),
    );
    expect(Array.from(d.x)).toEqual([-20.5, -20.5, 3]);
    expect(Array.from(d.pressure!)).toEqual([0, 1, 1]);
    expect(Array.from(d.tiltX!)).toEqual([-90, 90, 90]);
    expect(Array.from(d.twist!)).toEqual([359, 1, 359]);
    expect(Array.from(d.dt!)).toEqual([0, 65_535, 0]); // clamped to 65 535; negative → 0
    expect(decodeSamples(encodeSamples([{ x: 1, y: 2 }])).n).toBe(1);
  });
});

describe("SMP1 never invents values", () => {
  it("rejects a declared channel missing on any sample", () => {
    const s = trace(10, { pressure: true });
    delete s[4].pressure;
    expect(() => encodeSamples(s, { pressure: true })).toThrow(/declared but missing/);
    expect(() => encodeSamples(trace(5), { tilt: true })).toThrow(SampleCodecError);
    expect(() => encodeSamples([{ x: 1, y: 2, pressure: NaN }], { pressure: true })).toThrow(
      SampleCodecError,
    );
  });

  it("drops channels that weren't declared, even if present", () => {
    const d = decodeSamples(encodeSamples(trace(5, { pressure: true })));
    expect(d.pressure).toBeUndefined();
  });
});

describe("SMP1 rejects bad input", () => {
  const good = encodeSamples(trace(20, { pressure: true }), { pressure: true });

  it("sample count bounds", () => {
    expect(() => encodeSamples([])).toThrow(SampleCodecError);
    const many = Array.from({ length: MAX_SAMPLES_PER_OP + 1 }, (_, i) => ({ x: i, y: 0 }));
    expect(() => encodeSamples(many)).toThrow(/split long strokes/);
    expect(decodeSamples(encodeSamples(many.slice(0, MAX_SAMPLES_PER_OP))).n).toBe(
      MAX_SAMPLES_PER_OP,
    );
  });

  it("truncation, trailing bytes, unknown format and unknown channels", () => {
    for (let cut = 0; cut < good.length; cut++) {
      expect(() => decodeSamples(good.subarray(0, cut))).toThrow(SampleCodecError);
    }
    expect(() => decodeSamples(new Uint8Array([...good, 0]))).toThrow(/trailing/);
    expect(() => decodeSamples(new Uint8Array([2, ...good.subarray(1)]))).toThrow(/format/);
    expect(() => decodeSamples(new Uint8Array([1, 0x10, ...good.subarray(2)]))).toThrow(/channels/);
    expect(() => peekSamplesHeader(new Uint8Array([1]))).toThrow(SampleCodecError);
  });

  it("out-of-range values in corrupt data", () => {
    // pressure p0 = 1024 (> 1023)
    expect(() => decodeSamples(new Uint8Array([1, CH_PRESSURE, 1, 0, 0, 0x00, 0x04]))).toThrow(
      /pressure/,
    );
    // tilt tx0 = 100
    expect(() => decodeSamples(new Uint8Array([1, CH_TILT, 1, 0, 0, 100, 0]))).toThrow(/tilt/);
  });
});

describe("SMP1 size (doc §4.2 table; measured on synthetic 120 Hz traces, 200 samples)", () => {
  const cases = [
    { name: "mouse, no time", s: trace(200), ch: {}, estimate: 512 },
    {
      name: "pen with pressure",
      s: trace(200, { pressure: true }),
      ch: { pressure: true },
      estimate: 922,
    },
    {
      name: "pen with pressure, tilt and time",
      s: trace(200, { pressure: true, tilt: true, time: true }),
      ch: { pressure: true, tilt: true, time: true },
      estimate: 1434,
    },
  ];
  const measured: Record<string, { bytes: number; json: number }> = {};

  for (const c of cases) {
    it(`${c.name}: within the documented estimate and ≥ 8× smaller than JSON`, () => {
      const bytes = encodeSamples(c.s, c.ch).byteLength;
      const json = JSON.stringify(c.s).length;
      measured[c.name] = { bytes, json };
      expect(bytes).toBeLessThanOrEqual(c.estimate);
      expect(json / bytes).toBeGreaterThanOrEqual(8);
    });
  }

  it("reports the measurements", () => {
    console.log(`SMP1 sizes: ${JSON.stringify(measured)}`);
    expect(Object.keys(measured)).toHaveLength(3);
  });
});
