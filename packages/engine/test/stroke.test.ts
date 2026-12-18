import { describe, expect, it } from "vitest";
import { brushSupported, DAB_STRIDE, DabGenerator, DabList, generateDabs } from "../src/brush/dabs";
import { validateBrushParams, type BrushParams } from "../src/brush/params";
import { BRUSH_PRESETS } from "../src/brush/presets";
import { sha256 } from "../src/core/hash";
import { toHex } from "../src/core/encoding";
import { mulberry32 } from "../src/core/prng";
import { StrokeFilter } from "../src/stroke/filters";
import { concatSamples, SampleBuffer } from "../src/stroke/samples";
import {
  CH_PRESSURE,
  CH_TILT,
  CH_TIME,
  CH_TWIST,
  decodeSamples,
  encodeSamples,
  MAX_SAMPLES_PER_OP,
  type DecodedSamples,
} from "../src/stroke/smp1";
import { devDabHashes } from "../src/dev/draw-fixtures";
import { TEST_BRUSH } from "./fixtures/doc";
import { trace } from "./fixtures/traces";

const brush = (patch: Partial<BrushParams> = {}, dyn: Partial<BrushParams["dynamics"]> = {}) =>
  ({ ...TEST_BRUSH, ...patch, dynamics: { ...TEST_BRUSH.dynamics, ...dyn } }) as BrushParams;

/** Fills a SampleBuffer from synthetic raw samples (with twist and arbitrary sub-px values). */
function fill(channels: number, n: number, seed = 3) {
  const rnd = mulberry32(seed);
  const src = trace(n, { pressure: true, tilt: true, time: true, seed });
  const buf = new SampleBuffer(channels, 16);
  for (const s of src) {
    buf.push(
      s.x + rnd() * 0.37 - 400,
      s.y - rnd() * 0.21,
      s.pressure! + (rnd() - 0.5) * 1e-4,
      s.tiltX! + rnd() * 0.9,
      s.tiltY! - rnd() * 0.9,
      rnd() * 720 - 180,
      s.t! + rnd() * 0.6,
    );
  }
  return buf;
}

function expectSamplesEqual(a: DecodedSamples, b: DecodedSamples) {
  expect(a.n).toBe(b.n);
  expect(a.channels).toBe(b.channels);
  const n = a.n;
  expect(Array.from(a.x.subarray(0, n))).toEqual(Array.from(b.x.subarray(0, n)));
  expect(Array.from(a.y.subarray(0, n))).toEqual(Array.from(b.y.subarray(0, n)));
  for (const k of ["pressure", "tiltX", "tiltY", "twist", "dt"] as const) {
    expect(!!a[k]).toBe(!!b[k]);
    if (a[k]) expect(Array.from(a[k]!.subarray(0, n))).toEqual(Array.from(b[k]!.subarray(0, n)));
  }
}

const ALL = CH_PRESSURE | CH_TILT | CH_TWIST | CH_TIME;

describe("SampleBuffer: live values are exactly the replayed (decoded) values", () => {
  for (const [name, ch] of [
    ["mouse (time only)", CH_TIME],
    ["no channels", 0],
    ["pen pressure", CH_PRESSURE | CH_TIME],
    ["pen pressure + tilt + twist", ALL],
  ] as const) {
    it(name, () => {
      const buf = fill(ch, 777);
      const raw = buf.rawSamples();
      const decoded = decodeSamples(
        encodeSamples(raw, {
          pressure: !!(ch & CH_PRESSURE),
          tilt: !!(ch & CH_TILT),
          twist: !!(ch & CH_TWIST),
          time: !!(ch & CH_TIME),
        }),
      );
      expectSamplesEqual(buf, decoded);
    });
  }

  it("long strokes split into continuation ops replay identically (dt resets per op)", () => {
    const n = MAX_SAMPLES_PER_OP + 1234;
    const buf = new SampleBuffer(CH_PRESSURE | CH_TIME, 1024);
    for (let i = 0; i < n; i++)
      buf.push(i * 0.3, Math.sin(i / 50) * 40, (i % 900) / 900, 0, 0, 0, i * 7.9);
    const parts = [];
    for (let from = 0; from < n; from += MAX_SAMPLES_PER_OP) {
      const raw = buf.rawSamples(from, Math.min(n, from + MAX_SAMPLES_PER_OP));
      parts.push(decodeSamples(encodeSamples(raw, { pressure: true, time: true })));
    }
    expect(parts).toHaveLength(2);
    expectSamplesEqual(buf, concatSamples(parts));
  });
});

describe("StrokeFilter", () => {
  it("retains stationary channel changes with default-strength stabilization", () => {
    const f = new StrokeFilter();
    const out = new SampleBuffer(ALL, 16);
    f.begin({ smoothing: 0.36, stabilization: 0.12, viewScale: 1 });
    expect(f.push(out, 10, 10, 0.1, 0, 0, 0, 10)).toBe(true);
    expect(f.push(out, 10, 10, 0.8, 12, -5, 90, 10)).toBe(true);
    expect(f.push(out, 10, 10, 0.8, 12, -5, 90, 10)).toBe(false);
    f.finish(out);
    const decoded = decodeSamples(
      encodeSamples(out.rawSamples(), { pressure: true, tilt: true, twist: true, time: true }),
    );
    expect(decoded.n).toBe(2);
    expect(Array.from(decoded.x)).toEqual([10, 10]);
    expect(decoded.pressure![1]).toBeGreaterThan(decoded.pressure![0]);
    expect(decoded.tiltX![1]).toBe(12);
    expect(decoded.tiltY![1]).toBe(-5);
    expect(decoded.twist![1]).toBe(90);
    expect(decoded.dt![1]).toBe(0);
    expect(out.capacity).toBe(16);
  });

  it("retains same-clock pressure/tilt/twist changes, but drops a genuinely identical sample", () => {
    const f = new StrokeFilter(),
      out = new SampleBuffer(CH_PRESSURE | CH_TILT | CH_TWIST | CH_TIME, 16);
    f.begin({ smoothing: 0, stabilization: 0, viewScale: 1 });
    const points = [
      [10, 10, 0.01, 0, 0, 0, 10],
      [10, 10, 0.02, 0, 0, 0, 10],
      [10, 10, 0.02, 12, 0, 0, 10],
      [10, 10, 0.02, 12, 5, 0, 10],
      [10, 10, 0.02, 12, 5, 90, 10],
    ];
    for (const point of points) expect(f.pushSlot(out, new Float64Array(point))).toBe(true);
    expect(f.pushSlot(out, new Float64Array(points.at(-1)!))).toBe(false);
    expect(out.n).toBe(5);
    expect(f.dropped).toBe(1);
    const decoded = decodeSamples(
      encodeSamples(out.rawSamples(), { pressure: true, tilt: true, twist: true, time: true }),
    );
    expect(decoded.n).toBe(5);
    expect(decoded.pressure![1]).toBeGreaterThan(decoded.pressure![0]);
    expect(decoded.twist![4]).toBe(90);
  });

  it("rejects non-finite pen channels without poisoning the next valid sample", () => {
    const f = new StrokeFilter(),
      out = new SampleBuffer(CH_PRESSURE | CH_TILT | CH_TWIST, 8);
    f.begin({ smoothing: 0, stabilization: 0, viewScale: 1 });
    for (const field of [2, 3, 4, 5]) {
      const sample = new Float64Array([10, 10, 0.1, 0, 0, 0, 10]);
      sample[field] = NaN;
      expect(f.pushSlot(out, sample)).toBe(false);
    }
    expect(out.n).toBe(0);
    expect(f.push(out, 10, 10, 0.1, 0, 0, 0, 10)).toBe(true);
    expect(out.n).toBe(1);
  });
  const run = (smoothing: number, stabilization: number, pts: number[][], viewScale = 1) => {
    const f = new StrokeFilter();
    const out = new SampleBuffer(CH_PRESSURE | CH_TIME, 64);
    f.begin({ smoothing, stabilization, viewScale });
    for (const [x, y, t, p = 0.5] of pts) f.push(out, x, y, p, 0, 0, 0, t);
    return { f, out };
  };

  it("passes samples through with smoothing and stabilization off", () => {
    const { out } = run(0, 0, [
      [1, 2, 0, 0.2],
      [5, 6, 8, 0.3],
      [9, 1, 16, 0.4],
    ]);
    expect(Array.from(out.x.subarray(0, out.n))).toEqual([1, 5, 9]);
    expect(Array.from(out.y.subarray(0, out.n))).toEqual([2, 6, 1]);
    expect(out.pressure![2]).toBeCloseTo(0.4, 3);
  });

  it("drops non-monotonic, duplicate and non-finite samples", () => {
    const { f, out } = run(0, 0, [
      [0, 0, 10],
      [1, 0, 9], // time went backwards
      [0, 0, 10], // exact duplicate
      [NaN, 0, 11],
      [2, 0, 12],
    ]);
    expect(out.n).toBe(2);
    expect(f.dropped).toBe(3);
  });

  it("smoothing reduces jitter on a noisy straight line", () => {
    const rnd = mulberry32(5);
    const pts = Array.from({ length: 200 }, (_, i) => [i * 2, 100 + (rnd() - 0.5) * 6, i * 8]);
    const dev = (b: SampleBuffer) => {
      let s = 0;
      for (let i = 20; i < b.n; i++) s += Math.abs(b.y[i] - 100);
      return s / (b.n - 20);
    };
    expect(dev(run(0.8, 0, pts).out)).toBeLessThan(dev(run(0, 0, pts).out) * 0.6);
  });

  it("lazy stabilizer: the brush trails by the string length, then catches up on finish", () => {
    const pts = Array.from({ length: 50 }, (_, i) => [i * 4, 0, i * 8]);
    const { f, out } = run(0, 0.5, pts, 1); // radius = 20 canvas px at 100%
    const lastBefore = out.x[out.n - 1];
    expect(196 - lastBefore).toBeCloseTo(20, 5);
    f.finish(out);
    expect(out.x[out.n - 1]).toBe(196);
    // At 200% zoom the same string is 10 canvas px.
    const z = run(0, 0.5, pts, 2).out;
    expect(196 - z.x[z.n - 1]).toBeCloseTo(10, 5);
  });

  it("smoothing alone: the stroke still ends where the pen lifted", () => {
    // A quick flick: one-euro smoothing trails the pen, so without a catch-up tail the ink
    // stopped short of the lift point.
    const pts = Array.from({ length: 12 }, (_, i) => [i * 12, i * 3, i * 8]);
    const { f, out } = run(0.5, 0, pts);
    const short = Math.hypot(132 - out.x[out.n - 1], 33 - out.y[out.n - 1]);
    expect(short).toBeGreaterThan(2);
    f.finish(out);
    expect(out.x[out.n - 1]).toBeCloseTo(132, 6);
    expect(out.y[out.n - 1]).toBeCloseTo(33, 6);
    // The tail is evenly spaced and keeps the last pressure.
    expect(out.pressure![out.n - 1]).toBeCloseTo(0.5, 3);
    const n = out.n;
    f.finish(out); // a second finish adds nothing
    expect(out.n).toBe(n);
  });

  it("smoothing and stabilizer off: finish adds no tail", () => {
    const { f, out } = run(0, 0, [
      [0, 0, 0],
      [10, 0, 8],
    ]);
    f.finish(out);
    expect(out.n).toBe(2);
  });

  it("stabilizer: movement inside the string emits nothing", () => {
    const { out } = run(0, 1, [
      [0, 0, 0],
      [10, 0, 8],
      [20, 10, 16],
    ]);
    expect(out.n).toBe(1);
  });
});

/** Feeds samples one at a time (as live input does) and returns the dab data. */
function live(b: BrushParams, seed: number, s: DecodedSamples, chunk = 1) {
  const gen = new DabGenerator(b, seed);
  const out = new DabList(4);
  const view: DecodedSamples = { ...s, n: 0 };
  for (let n = 0; n < s.n;) {
    n = Math.min(s.n, n + chunk);
    view.n = n;
    gen.advance(view, false, out);
  }
  gen.advance(s, true, out);
  return out;
}

const dabBytes = (d: DabList) => new Uint8Array(d.data.buffer, 0, d.n * DAB_STRIDE * 4);

const BRUSHES: [string, BrushParams][] = [
  ["test brush (pressure size)", TEST_BRUSH],
  [
    "jitter + scatter",
    brush({}, { jitter: { size: 0.4, angle: 0.5, scatter: 1.5, opacity: 0.3 } }),
  ],
  ["airbrush", brush({ airbrush: { rate: 60 }, spacing: 0.3 })],
  [
    "direction rotation, flat tip",
    brush({ tip: { shape: "round", roundness: 0.3, angle: 15 } }, { rotation: "direction" }),
  ],
  ["tilt size + tilt rotation", brush({}, { tilt: { size: 0.8, angle: true }, rotation: "tilt" })],
  [
    "max accumulate, pressure flow/opacity",
    brush(
      { accumulate: "max" },
      { pressure: { size: false, opacity: true, flow: true, curve: [0.1, 0.6, 0.4, 0.9] } },
    ),
  ],
  ["big 200 px brush", brush({ size: 200, spacing: 0.05 })],
];

describe("dab generator: live (incremental) ≡ replay (one shot), byte for byte", () => {
  const s = fill(ALL, 400, 11);
  for (const [name, b] of BRUSHES) {
    it(name, () => {
      const replay = generateDabs(b, 0xdeadbeef, s);
      expect(replay.n).toBeGreaterThan(50);
      for (const chunk of [1, 3, 17]) {
        const l = live(b, 0xdeadbeef, s, chunk);
        expect(l.n).toBe(replay.n);
        expect(Buffer.compare(dabBytes(l), dabBytes(replay))).toBe(0);
        expect(l.bbox()).toEqual(replay.bbox());
      }
    });
  }

  it("is deterministic across runs (golden hash of the dab stream)", async () => {
    // Pinned: a change here changes how every existing stroke renders (doc §1, Perf §8.6).
    const hashes: string[] = [];
    for (const [, b] of BRUSHES)
      hashes.push(toHex(await sha256(dabBytes(generateDabs(b, 42, s)))).slice(0, 16));
    expect(hashes).toMatchInlineSnapshot(`
      [
        "ec81dc94b8611982",
        "b9526c7969b9687e",
        "c458f3accb65d16b",
        "11734136c9ded84e",
        "4c303e2d0e79e23f",
        "1ad089bf7ff982ff",
        "6b38e03cd17b0adc",
      ]
    `);
  });

  it("jitter depends only on the seed", () => {
    const b = BRUSHES[1][1];
    const a1 = dabBytes(generateDabs(b, 1, s));
    expect(Buffer.compare(a1, dabBytes(generateDabs(b, 1, s)))).toBe(0);
    expect(Buffer.compare(a1, dabBytes(generateDabs(b, 2, s)))).not.toBe(0);
  });
});

describe("dab generator behaviour", () => {
  const line = (n: number, ch: number, step = 1, p = 1) => {
    const b = new SampleBuffer(ch, 8);
    for (let i = 0; i < n; i++) b.push(i * step, 50, p, 0, 0, 0, i * 8);
    return b;
  };

  it("spaces dabs by spacing × diameter along the path", () => {
    const b = brush({ size: 20, spacing: 0.25, minSize: 1 });
    const d = generateDabs(b, 1, line(101, CH_TIME));
    for (let i = 1; i < d.n; i++) {
      expect(d.data[i * DAB_STRIDE] - d.data[(i - 1) * DAB_STRIDE]).toBeCloseTo(5, 3);
    }
    expect(d.n).toBe(21); // 100 px / 5 px + the first dab
  });

  it("never simulates pressure: strokes without a pressure channel use full size", () => {
    const d = generateDabs(TEST_BRUSH, 1, line(40, CH_TIME, 3));
    for (let i = 0; i < d.n; i++) expect(d.data[i * DAB_STRIDE + 2]).toBe(TEST_BRUSH.size / 2);
  });

  it("pressure scales size between minSize and size through the curve", () => {
    const d = generateDabs(TEST_BRUSH, 1, line(40, CH_PRESSURE | CH_TIME, 3, 0));
    expect(d.data[2]).toBeCloseTo((TEST_BRUSH.size * TEST_BRUSH.minSize) / 2, 5);
  });

  it("clamps sub-pixel dabs to a 1 px radius with area-scaled alpha", () => {
    const b = brush(
      { size: 0.5, flow: 1 },
      { pressure: { ...TEST_BRUSH.dynamics.pressure, size: false } },
    );
    const d = generateDabs(b, 1, line(10, CH_TIME));
    expect(d.data[2]).toBe(1);
    expect(d.data[5]).toBeCloseTo(0.0625, 6);
  });

  it("a tap (one sample) makes one dab", () => {
    expect(generateDabs(TEST_BRUSH, 1, line(1, CH_TIME)).n).toBe(1);
  });

  it("airbrush keeps spraying while the pen is still, from committed Δt (not wall time)", () => {
    const b = brush({ airbrush: { rate: 100 } });
    const still = new SampleBuffer(CH_TIME, 8);
    for (let i = 0; i < 11; i++) still.push(10, 10, 1, 0, 0, 0, i * 20); // 200 ms, no movement
    expect(generateDabs(b, 1, still).n).toBe(1 + 20);
    const noTime = new SampleBuffer(0, 8);
    for (let i = 0; i < 11; i++) noTime.push(10, 10, 1, 0, 0, 0, i * 20);
    expect(generateDabs(b, 1, noTime).n).toBe(1);
  });

  it("reports brushes the renderer can't draw yet (the eraser is supported since M4)", () => {
    expect(brushSupported(TEST_BRUSH)).toEqual({ ok: true });
    expect(brushSupported(brush({ eraser: true }))).toEqual({ ok: true });
    expect(
      brushSupported(brush({ tip: { shape: "texture", textureId: "a", roundness: 1, angle: 0 } })),
    ).toMatchObject({ ok: false });
    expect(
      brushSupported(brush({ grain: { textureId: "g", scale: 1, depth: 0.5 } })),
    ).toMatchObject({ ok: false });
    expect(brushSupported(brush({}, { velocity: { size: 0.5 } }))).toEqual({ ok: true });
  });
});

describe("velocity dynamics (finger and mouse strokes taper like ink)", () => {
  const ink = brush({ size: 20, minSize: 0.1 }, { velocity: { size: 0.7 } });
  /** A straight horizontal stroke: `speed` px per 8 ms sample. */
  function line(channels: number, step: number, n = 60) {
    const buf = new SampleBuffer(channels, 16);
    for (let i = 0; i < n; i++) buf.push(i * step, 100, 0.5, 0, 0, 0, i * 8);
    return buf;
  }
  const radii = (d: DabList) => Array.from({ length: d.n }, (_, i) => d.data[i * DAB_STRIDE + 2]);
  const mid = (r: number[]) => r[Math.floor(r.length * 0.7)];

  it("draws faster strokes thinner", () => {
    const slow = radii(generateDabs(ink, 1, line(CH_TIME, 2)));
    const fast = radii(generateDabs(ink, 1, line(CH_TIME, 30)));
    expect(mid(fast)).toBeLessThan(mid(slow) * 0.75);
    expect(mid(slow)).toBeGreaterThan(20 * 0.5 * 0.8); // slow strokes stay near full size
  });

  it("tapers in at the start of a stroke", () => {
    const r = radii(generateDabs(ink, 1, line(CH_TIME, 2)));
    expect(r[0]).toBeLessThan(mid(r) * 0.6);
    for (let i = 1; i < 10; i++) expect(r[i]).toBeGreaterThanOrEqual(r[i - 1] - 1e-4);
  });

  it("is ignored when the pen reports real pressure", () => {
    const plain = brush({ size: 20, minSize: 0.1 });
    const withVel = generateDabs(ink, 1, line(CH_TIME | CH_PRESSURE, 30));
    const without = generateDabs(plain, 1, line(CH_TIME | CH_PRESSURE, 30));
    expect(Buffer.compare(dabBytes(withVel), dabBytes(without))).toBe(0);
  });

  it("live (incremental) ≡ replay, byte for byte", () => {
    const s = fill(CH_TIME, 400, 7);
    const replay = generateDabs(ink, 9, s);
    expect(replay.n).toBeGreaterThan(50);
    for (const chunk of [1, 3, 17]) {
      const l = live(ink, 9, s, chunk);
      expect(Buffer.compare(dabBytes(l), dabBytes(replay))).toBe(0);
    }
  });

  it("is on for the pencil, inks, marker and round brush, off for airbrush and erasers", () => {
    const on = BRUSH_PRESETS.filter((p) => p.params.dynamics.velocity).map((p) => p.id);
    expect(on).toEqual(["pencil", "ink", "marker", "brush-pen", "round-brush"]);
  });
});

describe("cross-engine dab golden (shared with the browser E2E)", () => {
  it("devDabHashes is pinned (apps/web/e2e/engine-draw.spec.ts checks the same values)", async () => {
    expect(await devDabHashes()).toMatchInlineSnapshot(`
      [
        "acf90975be87fe1f",
        "b534ca79d0c7c7be",
        "33d20173d06da0af",
        "d1456faa1bedaf22",
        "71b1d90601535b39",
      ]
    `);
  });
});

describe("shipped brush presets (M4 goldens)", () => {
  const s = fill(ALL, 400, 11);
  it("are valid, supported by the renderer, and live ≡ replay", () => {
    for (const p of BRUSH_PRESETS) {
      expect(validateBrushParams(p.params).ok, p.id).toBe(true);
      expect(brushSupported(p.params), p.id).toEqual({ ok: true });
      expect(p.params.eraser, p.id).toBe(p.kind === "erase");
      const replay = generateDabs(p.params, 7, s);
      expect(replay.n, p.id).toBeGreaterThan(10);
      const l = live(p.params, 7, s, 5);
      expect(Buffer.compare(dabBytes(l), dabBytes(replay)), p.id).toBe(0);
    }
  });

  it("dab streams are pinned", async () => {
    const out: Record<string, string> = {};
    for (const p of BRUSH_PRESETS)
      out[p.id] = toHex(await sha256(dabBytes(generateDabs(p.params, 42, s)))).slice(0, 16);
    expect(out).toMatchInlineSnapshot(`
      {
        "airbrush": "4c70cc6ba9e9a3d7",
        "blend": "62cec1c298e4d803",
        "brush-pen": "6ef5fed95ff66635",
        "calligraphy": "242a83e3e9d24880",
        "charcoal": "3dc7e8096c8bbea6",
        "colored-pencil": "236134d0c2aaf1cd",
        "crayon": "227d8c113dafca08",
        "eraser": "091d66c41b100581",
        "felt-tip": "7115efed5b1d5a87",
        "fineliner": "d327f6a3c64f6a5e",
        "flat-brush": "6dae22486c35d8bc",
        "gouache": "a376154f71616eac",
        "hard-airbrush": "1f31ad276830ae2e",
        "highlighter": "7bb06590d6eee28a",
        "ink": "f87edab89050fc87",
        "marker": "fedcc5bb0b5496bb",
        "mechanical": "ed27a9138a000095",
        "pencil": "ed0856f955a1116f",
        "pencil-hard": "61788e1662c3957f",
        "pencil-soft": "15d30db5a66a4287",
        "round-brush": "f8986a48098fcdfa",
        "soft-eraser": "7fb5b3810fbb94c9",
        "technical": "6ef38356a7392820",
        "watercolor": "e473a670c96581d6",
      }
    `);
  });
});

describe("blend pen", () => {
  it("glides the colour mix 0 → 1 → 0 along the stroke; other brushes keep mix 0", () => {
    const blend = BRUSH_PRESETS.find((p) => p.id === "blend")!.params;
    const len = blend.dynamics.blend!.length;
    const s = fill(ALL, Math.ceil((len * 2.2) / 2), 11); // a long stroke (> one round trip)
    const dabs = generateDabs(blend, 3, s);
    const mixes = Array.from({ length: dabs.n }, (_, i) => dabs.data[i * DAB_STRIDE + 7]);
    expect(mixes[0]).toBe(0);
    expect(Math.max(...mixes)).toBeGreaterThan(0.99);
    expect(mixes.at(-1)!).toBeLessThan(Math.max(...mixes)); // and on the way back
    for (let i = 1; i < mixes.length; i++)
      expect(Math.abs(mixes[i] - mixes[i - 1])).toBeLessThan(0.05);
    const ink = generateDabs(BRUSH_PRESETS.find((p) => p.id === "ink")!.params, 3, s);
    for (let i = 0; i < ink.n; i++) expect(ink.data[i * DAB_STRIDE + 7]).toBe(0);
  });
});
