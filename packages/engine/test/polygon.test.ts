import { describe, expect, it } from "vitest";
import { classifyOp } from "../src/doc/schema";
import {
  lassoFillOp,
  pathArea,
  polygonPatch,
  polygonPoints,
  SHAPE_UNITS,
} from "../src/render/polygon";
import { planLayer } from "../src/render/sources";

const poly = (...xy: number[]) => ({
  pts: Float64Array.from(xy),
  color: 0x336699,
  opacity: 1,
  aa: true,
});

const alpha = (img: { w: number; rgba: Uint8Array }, x: number, y: number) =>
  img.rgba[(y * img.w + x) * 4 + 3];

const coverage = (img: { rgba: Uint8Array } | null) => {
  if (!img) return 0;
  let s = 0;
  for (let i = 3; i < img.rgba.length; i += 4) s += img.rgba[i];
  return s / 255;
};

describe("polygon rasterizer (lasso fill)", () => {
  it("uses actual area for tiny convex shapes that fall between supersamples", () => {
    const square = polygonPatch(
      poly(20, 20, 20.125, 20, 20.125, 20.125, 20, 20.125),
      20,
      20,
      1,
      1,
    )!;
    expect(alpha(square, 0, 0)).toBe(4); // 1/64 pixel, rather than disappearing
    const triangle = poly(20, 20, 20.125, 20, 20, 20.125);
    const patch = polygonPatch(triangle, 20, 20, 1, 1)!;
    expect(alpha(patch, 0, 0)).toBe(2);
    expect(polygonPatch({ ...triangle, aa: false }, 20, 20, 1, 1)).toBeNull();
    const reversed = polygonPatch(poly(20, 20.125, 20.125, 20, 20, 20), 20, 20, 1, 1)!;
    expect(reversed.rgba).toEqual(patch.rgba);
  });

  it("tiny convex coverage is identical across a tile boundary and clipped calls", () => {
    const p = poly(255.875, 255.875, 256.125, 255.875, 255.875, 256.125);
    const whole = polygonPatch(p, 255, 255, 2, 2)!;
    for (let y = 255; y <= 256; y++)
      for (let x = 255; x <= 256; x++) {
        const part = polygonPatch(p, x, y, 1, 1);
        expect(part?.rgba[3] ?? 0).toBe(alpha(whole, x - 255, y - 255));
      }
  });

  it("keeps nonzero winding for small self-intersections and repeated loops", () => {
    const bow = polygonPatch(poly(0, 0, 2, 2, 2, 0, 0, 2), 0, 0, 2, 2)!;
    expect(coverage(bow)).toBeGreaterThan(0);
    const once = polygonPatch(poly(0, 0, 1, 0, 1, 1, 0, 1), 0, 0, 1, 1)!;
    const twice = polygonPatch(poly(0, 0, 1, 0, 1, 1, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1), 0, 0, 1, 1)!;
    expect(twice.rgba).toEqual(once.rgba);
  });
  it("fills a pixel-aligned square exactly", () => {
    const img = polygonPatch(poly(10, 10, 20, 10, 20, 20, 10, 20), 0, 0, 30, 30)!;
    expect(alpha(img, 10, 10)).toBe(255);
    expect(alpha(img, 19, 19)).toBe(255);
    expect(alpha(img, 9, 10)).toBe(0);
    expect(alpha(img, 20, 15)).toBe(0);
    expect(coverage(img)).toBe(100);
    // Straight alpha: colour stays the fill colour at every covered pixel.
    expect([...img.rgba.slice((10 * 30 + 10) * 4, (10 * 30 + 10) * 4 + 3)]).toEqual([
      0x33, 0x66, 0x99,
    ]);
  });

  it("anti-aliases edges in 16 coverage levels", () => {
    const img = polygonPatch(poly(10.5, 10, 20, 10, 20, 20, 10.5, 20), 0, 0, 30, 30)!;
    expect(alpha(img, 10, 15)).toBe(128); // half the pixel: 8 / 16
    expect(alpha(img, 11, 15)).toBe(255);
    const hard = polygonPatch(
      { ...poly(10.5, 10, 20, 10, 20, 20, 10.5, 20), aa: false },
      0,
      0,
      30,
      30,
    )!;
    expect([0, 255]).toContain(alpha(hard, 10, 15));
  });

  it("covers a triangle's area and a concave L-shape's area", () => {
    expect(coverage(polygonPatch(poly(0, 0, 40, 0, 0, 40), 0, 0, 40, 40))).toBeCloseTo(800, -1);
    const L = poly(0, 0, 30, 0, 30, 10, 10, 10, 10, 30, 0, 30);
    expect(coverage(polygonPatch(L, 0, 0, 30, 30))).toBe(500);
    expect(alpha(polygonPatch(L, 0, 0, 30, 30)!, 20, 20)).toBe(0); // the notch stays empty
  });

  it("uses non-zero winding: a self-intersecting bow tie fills both lobes", () => {
    const img = polygonPatch(poly(0, 0, 20, 20, 20, 0, 0, 20), 0, 0, 20, 20)!;
    // Lobes left and right (opposite windings, +1 and −1); gaps above and below the crossing.
    expect(alpha(img, 2, 10)).toBe(255);
    expect(alpha(img, 17, 10)).toBe(255);
    expect(alpha(img, 10, 2)).toBe(0);
    expect(alpha(img, 10, 17)).toBe(0);
  });

  it("tiles seamlessly: rasterizing in pieces equals rasterizing at once", () => {
    const p = poly(3.3, 7.1, 61.7, 2.2, 55.5, 58.9, 30.1, 33.3, 8.8, 49.4);
    const whole = polygonPatch(p, 0, 0, 64, 64)!;
    for (const [x, y] of [
      [0, 0],
      [32, 0],
      [0, 32],
      [32, 32],
    ]) {
      const part = polygonPatch(p, x, y, 32, 32);
      for (let yy = 0; yy < 32; yy++)
        for (let xx = 0; xx < 32; xx++)
          expect(part ? alpha(part, xx, yy) : 0).toBe(alpha(whole, x + xx, y + yy));
    }
  });

  it("returns null for rectangles the shape doesn't reach", () => {
    expect(polygonPatch(poly(0, 0, 10, 0, 10, 10), 100, 100, 32, 32)).toBeNull();
    expect(polygonPatch(poly(0, 0, 10, 0), 0, 0, 32, 32)).toBeNull();
  });
});

describe("lassoFillOp", () => {
  it("builds a valid schema-v1 filled polygon in 1/8 px", () => {
    const op = lassoFillOp([10, 10, 50.25, 10, 50.25, 40, 10, 40], 0xff8cbc, "user1", {
      now: 1,
    })!;
    expect(classifyOp(op).cls).toBe("known");
    expect(op).toMatchObject({ k: "shape", shape: "polygon", fill: { color: 0xff8cbc }, aa: true });
    expect(op.pts.slice(0, 4)).toEqual([80, 80, 402, 80]);
    expect(op.bbox).toEqual([10, 10, 41, 30]);
    const back = polygonPoints(op);
    expect(back[2]).toBe(402 / SHAPE_UNITS);
  });

  it("ignores scribbles too small to fill and drops jitter", () => {
    expect(lassoFillOp([0, 0, 1, 0, 1, 1], 0, "u")).toBeNull();
    expect(lassoFillOp([0, 0, 50, 0], 0, "u")).toBeNull();
    const jittery = [0, 0, 0.1, 0, 0.2, 0, 40, 0, 40, 40, 0, 40];
    expect(lassoFillOp(jittery, 0, "u")!.pts).toHaveLength(8);
    expect(pathArea([0, 0, 40, 0, 40, 40, 0, 40])).toBe(1600);
  });

  it("plans filled polygons as render sources; outlined shapes stay pending", () => {
    const fill = lassoFillOp([0, 0, 40, 0, 40, 40], 0x123456, "u")!;
    const outlined = {
      ...lassoFillOp([0, 0, 40, 0, 40, 40], 0x123456, "u")!,
      stroke: { width: 2, color: 0, join: "round" as const, cap: "round" as const },
    };
    const plan = planLayer([fill, outlined], () => undefined);
    expect(plan.sources).toHaveLength(1);
    expect(plan.sources[0]).toMatchObject({
      kind: "polygon",
      color: 0x123456,
      x: 0,
      y: 0,
      w: 40,
      h: 40,
    });
    expect(plan.pending).toEqual({ shape: 1 });
  });
});
