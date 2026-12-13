import { describe, expect, it } from "vitest";
import { DAB_STRIDE, generateDabs, type DabList } from "../src/brush/dabs";
import { prepareBrush } from "../src/doc/store";
import type { StrokeOp } from "../src/doc/types";
import { planLayer, type StrokeSource } from "../src/render/sources";
import {
  cleanStroke,
  cleanupEpsilon,
  simplifyIndices,
  type RawSample,
} from "../src/stroke/cleanup";
import { concatSamples } from "../src/stroke/samples";
import { decodeSamples } from "../src/stroke/smp1";
import { BrushTool, type StrokeRenderer } from "../src/tools/brush-tool";
import { newStore, TEST_BRUSH, USER } from "./fixtures/doc";

/** A small deterministic PRNG for jitter. */
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}
const S = (x: number, y: number, t: number, pressure = 0.5): RawSample => ({
  x,
  y,
  pressure,
  tiltX: 0,
  tiltY: 0,
  twist: 0,
  t,
});
const SET = { strength: 0.6, viewScale: 1, size: 8 };

describe("line smoothing: post-stroke cleanup", () => {
  it("does nothing when off or with too few samples", () => {
    expect(cleanStroke([S(0, 0, 0), S(5, 5, 8), S(9, 1, 16)], { ...SET, strength: 0 })).toBe(null);
    expect(cleanStroke([S(0, 0, 0), S(5, 5, 8)], SET)).toBe(null);
    // Tolerance is in screen px: zoomed in 4×, a quarter as many canvas px.
    expect(cleanupEpsilon({ ...SET, viewScale: 4 })).toBeCloseTo(cleanupEpsilon(SET) / 4);
  });

  it("straightens a shaky line, keeps its ends and keeps time running forward", () => {
    const r = rng(3);
    const pts = Array.from({ length: 200 }, (_, i) => S(i, 100 + (r() - 0.5) * 1.6, i * 8));
    const out = cleanStroke(pts, SET)!;
    const wobble = (a: RawSample[]) => Math.max(...a.map((p) => Math.abs(p.y - 100)));
    expect(wobble(out)).toBeLessThan(wobble(pts));
    expect(out.length).toBeLessThan(pts.length / 4);
    expect(out[0]).toEqual(pts[0]);
    expect(out.at(-1)).toEqual(pts.at(-1));
    for (let i = 1; i < out.length; i++) expect(out[i].t).toBeGreaterThanOrEqual(out[i - 1].t);
  });

  it("keeps a deliberate corner sharp", () => {
    const pts: RawSample[] = [];
    for (let i = 0; i <= 50; i++) pts.push(S(i * 2, 0, i * 8));
    for (let i = 1; i <= 50; i++) pts.push(S(100, i * 2, 400 + i * 8));
    const out = cleanStroke(pts, SET)!;
    const nearest = Math.min(...out.map((p) => Math.hypot(p.x - 100, p.y)));
    expect(nearest).toBeLessThan(0.01);
    // Nothing bulges past the corner.
    expect(Math.max(...out.map((p) => p.x))).toBeLessThanOrEqual(100.01);
    expect(Math.min(...out.map((p) => p.y))).toBeGreaterThanOrEqual(-0.01);
  });

  it("follows a jittery circle with a smooth curve close to it", () => {
    const r = rng(11);
    const pts = Array.from({ length: 360 }, (_, i) => {
      const a = (i / 360) * Math.PI * 1.9;
      const R = 80 + (r() - 0.5) * 1.2;
      return S(100 + R * Math.cos(a), 100 + R * Math.sin(a), i * 8);
    });
    const out = cleanStroke(pts, SET)!;
    for (const p of out) expect(Math.abs(Math.hypot(p.x - 100, p.y - 100) - 80)).toBeLessThan(2);
    // Smooth: no step turns more than a few degrees.
    let worst = 0;
    for (let i = 2; i < out.length; i++) {
      const a = Math.atan2(out[i - 1].y - out[i - 2].y, out[i - 1].x - out[i - 2].x);
      const b = Math.atan2(out[i].y - out[i - 1].y, out[i].x - out[i - 1].x);
      let d = Math.abs(b - a);
      if (d > Math.PI) d = 2 * Math.PI - d;
      worst = Math.max(worst, d);
    }
    expect((worst * 180) / Math.PI).toBeLessThan(12);
  });

  it("keeps a swell in pressure on a straight line", () => {
    const pts = Array.from({ length: 101 }, (_, i) =>
      S(i * 2, 0, i * 8, 0.2 + 0.7 * Math.sin((i / 100) * Math.PI)),
    );
    const out = cleanStroke(pts, SET)!;
    expect(Math.max(...out.map((p) => p.pressure))).toBeGreaterThan(0.85);
  });

  it("simplifies a very long stroke without recursion", () => {
    const pts = Array.from({ length: 100_000 }, (_, i) => S(i * 0.5, Math.sin(i / 50) * 40, i));
    const idx = simplifyIndices(pts, 0.5, 4);
    expect(idx[0]).toBe(0);
    expect(idx.at(-1)).toBe(pts.length - 1);
    expect(idx.length).toBeLessThan(pts.length / 10);
  });
});

class FakeRenderer implements StrokeRenderer {
  log: string[] = [];
  dabs: DabList | null = null;
  beginLiveStroke(layerId: string, _b: unknown, _c: number, dabs: DabList) {
    this.dabs = dabs;
    this.log.push(`begin ${layerId}`);
  }
  liveDabsAdded() {}
  cancelLiveStroke() {
    this.log.push("cancel");
  }
  commitLiveStroke(opIds: readonly string[]) {
    this.log.push(`commit ${opIds.length}`);
  }
  invalidate(layerId: string) {
    this.log.push(`invalidate ${layerId}`);
  }
}
const bytes = (d: DabList) => new Uint8Array(d.data.buffer, 0, d.n * DAB_STRIDE * 4).slice();

describe("line smoothing in the brush tool", () => {
  async function stroke(stabilize: number) {
    const store = newStore();
    const renderer = new FakeRenderer();
    const tool = new BrushTool({ store, renderer, author: USER, seed: () => 77 });
    tool.brush = await prepareBrush(TEST_BRUSH);
    tool.layerId = "L1";
    tool.stabilize = stabilize;
    const r = rng(5);
    expect(tool.begin({ pressure: false, tilt: false, twist: false }, 1)).toBe(true);
    for (let i = 0; i < 240; i++) tool.move(10 + i, 50 + (r() - 0.5) * 3, 0.5, 0, 0, 0, i * 8);
    tool.end();
    const op = (store.ops("L1") as StrokeOp[])[0];
    const samples = concatSamples([decodeSamples(op.samples)]);
    return { store, renderer, op, samples };
  }

  it("commits the cleaned stroke, and what was merged live is exactly what replay draws", async () => {
    const { store, renderer, samples } = await stroke(0.7);
    // Redrawn from the cleaned samples before the merge.
    expect(renderer.log).toEqual(["begin L1", "begin L1", "commit 1"]);
    const plan = planLayer(
      store.ops("L1"),
      () => undefined,
      (h) => store.brush(h),
    );
    const src = plan.sources[0] as StrokeSource;
    const replay = generateDabs(src.brush, src.seed, concatSamples(src.samples.map(decodeSamples)));
    expect(Buffer.compare(bytes(replay), bytes(renderer.dabs!))).toBe(0);
    // Fewer, steadier samples than with smoothing off.
    const off = await stroke(0);
    expect(samples.n).toBeLessThan(off.samples.n);
    const spread = (s: typeof samples) => {
      let m = 0;
      for (let i = 0; i < s.n; i++) m = Math.max(m, Math.abs(s.y[i] - 50));
      return m;
    };
    expect(spread(samples)).toBeLessThan(spread(off.samples));
  });

  it("with smoothing off, behaves exactly as before (one live stroke, no redraw)", async () => {
    const { renderer } = await stroke(0);
    expect(renderer.log).toEqual(["begin L1", "commit 1"]);
  });
});
