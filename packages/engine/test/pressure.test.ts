import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CLASSIFY_SAMPLES, PenClassifier, type PenEvent } from "../src/input/pressure";
import { mulberry32 } from "../src/core/prng";

/**
 * Pressure classification (Engine §4.2).
 *
 * Two kinds of fixtures:
 * - **Synthetic driver-shaped traces** below: deterministic stand-ins for the behaviours the
 *   design names (real analog pressure, a constant 0.5 from browsers that don't report pressure,
 *   0/1 switches, coarse low-resolution pressure, short taps). They are NOT recordings.
 * - **Recorded traces** in test/fixtures/pen-traces/*.json, captured with the /dev/draw trace
 *   recorder on real hardware. Each declares the classification its device should get. The
 *   directory has none yet: recording requires pen hardware that wasn't available (M3 report).
 */

type Sample = { pressure: number; tiltX?: number; tiltY?: number; twist?: number };

function classify(strokes: Sample[][]) {
  const events: PenEvent[] = [];
  const c = new PenClassifier((e) => events.push(e));
  for (const s of strokes) {
    c.beginStroke();
    for (const p of s) c.observe(p.pressure, p.tiltX ?? 0, p.tiltY ?? 0, p.twist ?? 0);
  }
  return { pen: c.pen, events };
}

const rnd = mulberry32(17);
const analog = (n: number): Sample[] =>
  Array.from({ length: n }, (_, i) => ({
    pressure: Math.round((0.15 + 0.6 * Math.sin(i / 9) ** 2 + rnd() * 0.01) * 65535) / 65535,
  }));
const constant = (n: number, v: number): Sample[] =>
  Array.from({ length: n }, () => ({ pressure: v }));

describe("pen pressure classification (synthetic driver-shaped traces)", () => {
  it("analog pressure → real, announced once", () => {
    const r = classify([analog(40), analog(40)]);
    expect(r.pen.pressure).toBe("real");
    expect(r.events).toEqual(["pressure-real"]);
  });

  it("constant 0.5 (browser doesn't report pressure) → binary after 16 samples, announced once", () => {
    const r = classify([constant(40, 0.5), constant(40, 0.5)]);
    expect(r.pen.pressure).toBe("binary");
    expect(r.events).toEqual(["pressure-binary"]);
  });

  it("0/1 switch values → binary", () => {
    const s = Array.from({ length: 20 }, (_, i) => ({ pressure: i % 3 === 0 ? 0 : 1 }));
    expect(classify([s]).pen.pressure).toBe("binary");
  });

  it("coarse pressure (few levels, e.g. 8-bit) still → real with ≥ 3 distinct values", () => {
    const s = [0.25, 0.25, 0.5, 0.5, 0.75, 0.75, 0.75].map((p) => ({ pressure: p }));
    expect(classify([s]).pen.pressure).toBe("real");
  });

  it("a short tap at 0.5 decides nothing", () => {
    expect(classify([constant(CLASSIFY_SAMPLES - 1, 0.5)]).pen.pressure).toBe("unknown");
  });

  it("late analog samples upgrade the fallback instead of being ignored after sample 16", () => {
    const s = [...constant(CLASSIFY_SAMPLES, 0.5), ...analog(30)];
    const result = classify([s]);
    expect(result.pen.pressure).toBe("real");
    expect(result.events).toEqual(["pressure-binary", "pressure-real"]);
  });

  it("ignores malformed pressure rather than announcing real pressure", () => {
    const invalid = [NaN, Infinity, -1, 2].map((pressure) => ({ pressure }));
    const c = new PenClassifier();
    c.beginStroke();
    for (const sample of invalid) c.observe(sample.pressure, 0, 0, 0);
    expect(c.pen.pressure).toBe("unknown");
  });

  it("binary can become real (driver started reporting); real is never downgraded", () => {
    const up = classify([constant(20, 0.5), analog(20)]);
    expect(up.pen.pressure).toBe("real");
    expect(up.events).toEqual(["pressure-binary", "pressure-real"]);
    const down = classify([analog(20), constant(20, 0.5)]);
    expect(down.pen.pressure).toBe("real");
    expect(down.events).toEqual(["pressure-real"]);
  });

  it("tilt: any non-zero → real; 16 zero samples and none ever → none", () => {
    expect(
      classify([
        [
          { pressure: 0.3, tiltX: 0 },
          { pressure: 0.4, tiltX: 12 },
        ],
      ]).pen.tilt,
    ).toBe("real");
    expect(classify([constant(16, 0.4)]).pen.tilt).toBe("none");
    expect(classify([[...constant(16, 0.4), { pressure: 0.4, tiltY: -3 }]]).pen.tilt).toBe("real");
  });

  it("twist and hover are only set when observed", () => {
    const c = new PenClassifier();
    expect(c.pen).toMatchObject({ seen: false, twist: "unknown", hover: "unknown" });
    c.beginStroke();
    c.observe(0.4, 0, 0, 30);
    c.observeHover();
    expect(c.pen).toMatchObject({ seen: true, twist: true, hover: true });
  });
});

describe("recorded pen traces (test/fixtures/pen-traces)", () => {
  type Recorded = {
    device: string;
    browser: string;
    expected: { pressure: "real" | "binary" | "unknown"; tilt?: "real" | "none" | "unknown" };
    events: {
      type: string;
      pointerType: string;
      pressure: number;
      tiltX: number;
      tiltY: number;
      twist: number;
    }[];
  };
  const dir = join(__dirname, "fixtures", "pen-traces");
  const files = readdirSync(dir).filter((f) => f.endsWith(".json"));

  it.skipIf(files.length > 0)(
    "NOT VERIFIED: no recorded traces yet (record with /dev/draw)",
    () => {
      expect(files).toEqual([]);
    },
  );

  for (const f of files) {
    it(f, () => {
      const t = JSON.parse(readFileSync(join(dir, f), "utf8")) as Recorded;
      const c = new PenClassifier();
      for (const e of t.events) {
        if (e.pointerType !== "pen") continue;
        if (e.type === "down") c.beginStroke();
        if (e.type === "down" || e.type === "move")
          c.observe(e.pressure, e.tiltX, e.tiltY, e.twist);
      }
      expect(c.pen.pressure).toBe(t.expected.pressure);
      if (t.expected.tilt) expect(c.pen.tilt).toBe(t.expected.tilt);
    });
  }
});
