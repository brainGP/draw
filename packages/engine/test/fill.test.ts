import { describe, expect, it } from "vitest";
import { decodePng } from "../src/raster/png";
import { LIMITS, validateOp } from "../src/doc/schema";
import {
  fillAlpha,
  fillPieces,
  fillPixels,
  floodMask,
  OpenFillAreaError,
  type FillOptions,
} from "../src/raster/fill";

/** White w × h image with a black ring (outline) of the given radius around the centre. */
function ring(w: number, h: number, radius: number, thick = 3) {
  const px = new Uint8Array(w * h * 4).fill(255);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const d = Math.hypot(x + 0.5 - w / 2, y + 0.5 - h / 2);
      if (Math.abs(d - radius) <= thick / 2) px.set([0, 0, 0, 255], (y * w + x) * 4);
    }
  return px;
}

const base: FillOptions = {
  tolerance: 40,
  expand: 0,
  soften: 0,
  style: "solid",
  color: 0xff3366,
  color2: 0x3366ff,
  opacity: 1,
};

describe("bucket fill", () => {
  it("rejects uniform colored and transparent backgrounds without changing pixels", () => {
    for (const rgba of [
      [40, 80, 120, 255],
      [0, 0, 0, 0],
    ]) {
      const img = new Uint8Array(40 * 30 * 4);
      for (let i = 0; i < img.length; i += 4) img.set(rgba, i);
      const before = img.slice();
      for (const gap of [0, 8])
        expect(() => floodMask(img, 40, 30, 20, 15, 40, gap, true)).toThrow(OpenFillAreaError);
      expect(img).toEqual(before);
    }
  });

  it("rejects connected background on every edge while preserving closed interior fill", () => {
    const img = ring(100, 80, 25);
    for (const [x, y] of [
      [50, 1],
      [50, 78],
      [1, 40],
      [98, 40],
    ])
      expect(() => floodMask(img, 100, 80, x, y, 40, 0, true)).toThrow(OpenFillAreaError);
    const guarded = floodMask(img, 100, 80, 50, 40, 40, 0, true);
    expect(guarded).toEqual(floodMask(img, 100, 80, 50, 40, 40));
  });

  it("rejects an open outline but retains the existing small-gap closing behavior", () => {
    const img = ring(160, 120, 45);
    for (let y = 55; y < 65; y++)
      for (let x = 80; x < 160; x++) img.set([255, 255, 255, 255], (y * 160 + x) * 4);
    expect(() => floodMask(img, 160, 120, 80, 60, 40, 0, true)).toThrow(OpenFillAreaError);
    const result = floodMask(img, 160, 120, 80, 60, 40, 8, true)!;
    expect(result.mask[0]).toBe(0);
    expect(result.mask[60 * 160 + 80]).toBe(1);
    expect(result).toEqual(floodMask(img, 160, 120, 80, 60, 40, 8));
  });

  it("fills inside a closed outline and stops at it", () => {
    const img = ring(100, 80, 30);
    const r = floodMask(img, 100, 80, 50, 40, 40)!;
    expect(r.mask[40 * 100 + 50]).toBe(1);
    expect(r.mask[0]).toBe(0); // outside the ring
    expect(r.bounds.w).toBeLessThanOrEqual(60);
    expect(r.count).toBeGreaterThan(Math.PI * 27 * 27 * 0.9);
    // Outside the ring is everything else.
    const out = floodMask(img, 100, 80, 1, 1, 40)!;
    expect(out.mask[40 * 100 + 50]).toBe(0);
    expect(floodMask(img, 100, 80, -1, 5, 40)).toBeNull();
  });

  it("expands under the outline and softens the edge", () => {
    const img = ring(100, 80, 30);
    const r = floodMask(img, 100, 80, 50, 40, 40)!;
    const crisp = fillAlpha(r.mask, 100, 80, r.bounds, 0, 0);
    const grown = fillAlpha(r.mask, 100, 80, r.bounds, 2, 0);
    const sum = (a: Uint8Array) => a.reduce((s, v) => s + (v ? 1 : 0), 0);
    expect(sum(grown.alpha)).toBeGreaterThan(sum(crisp.alpha));
    const soft = fillAlpha(r.mask, 100, 80, r.bounds, 0, 6);
    const partial = soft.alpha.filter((v) => v > 0 && v < 255).length;
    expect(partial).toBeGreaterThan(50);
    expect(crisp.alpha.filter((v) => v > 0 && v < 255).length).toBe(0);
  });

  it("blends two colours across the area (linear and radial)", () => {
    const img = ring(100, 80, 30);
    const r = floodMask(img, 100, 80, 50, 40, 40)!;
    const { alpha, area } = fillAlpha(r.mask, 100, 80, r.bounds, 0, 0);
    const at = (px: Uint8Array, cx: number, cy: number) => {
      const p = ((cy - area.y) * area.w + (cx - area.x)) * 4;
      return [px[p], px[p + 1], px[p + 2], px[p + 3]];
    };
    const lin = fillPixels(alpha, area, { ...base, style: "linear" });
    expect(at(lin, 50, r.bounds.y + 1)[0]).toBeGreaterThan(200); // top: colour 1 (red)
    expect(at(lin, 50, r.bounds.y + r.bounds.h - 2)[2]).toBeGreaterThan(200); // bottom: colour 2 (blue)
    const rad = fillPixels(alpha, area, {
      ...base,
      style: "radial",
      from: { x: 50, y: 40 },
      to: { x: 75, y: 40 },
    });
    const c = at(rad, 50, 40);
    expect(c[0]).toBeGreaterThan(240); // centre: colour 1
    expect(c[2]).toBeLessThan(130);
    expect(at(rad, 76, 40)[2]).toBeGreaterThan(240);
  });

  it("splits big, detailed fills into inline pieces that validate", async () => {
    const w = 400;
    const h = 300;
    const img = new Uint8Array(w * h * 4).fill(255);
    const r = floodMask(img, w, h, 10, 10, 40)!;
    const { alpha, area } = fillAlpha(r.mask, w, h, r.bounds, 0, 0);
    const px = fillPixels(alpha, area, { ...base, style: "radial" });
    const pieces = await fillPieces(px, area, {
      author: "u1",
      color: base.color,
      tolerance: 40,
      soft: false,
    });
    expect(pieces.length).toBeGreaterThan(1);
    let covered = 0;
    for (const p of pieces) {
      expect(p.ref.inline?.byteLength).toBe(p.ref.bytes);
      expect(p.ref.bytes).toBeLessThanOrEqual(LIMITS.inlineBlobBytes);
      expect(validateOp(p.op).ok).toBe(true);
      const img = await decodePng(p.ref.inline!);
      covered += img.w * img.h;
    }
    expect(covered).toBe(w * h);
    // A solid fill of the same area is one small piece.
    const solid = fillPixels(alpha, area, base);
    const one = await fillPieces(solid, area, {
      author: "u1",
      color: base.color,
      tolerance: 40,
      soft: false,
    });
    expect(one.length).toBe(1);
  });
});

describe("bucket fill: closing gaps", () => {
  /** A ring with an opening `open` px wide on its right side. */
  function brokenRing(w: number, h: number, radius: number, open: number) {
    const px = ring(w, h, radius);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++)
        if (x > w / 2 && Math.abs(y + 0.5 - h / 2) < open / 2)
          px.set([255, 255, 255, 255], (y * w + x) * 4);
    return px;
  }

  it("fills inside a ring that isn't quite closed, not the background", () => {
    const img = brokenRing(160, 120, 45, 10);
    const leaky = floodMask(img, 160, 120, 80, 60, 40)!;
    expect(leaky.mask[0]).toBe(1); // without gap closing the fill escapes
    const closed = floodMask(img, 160, 120, 80, 60, 40, 8)!;
    expect(closed.mask[0]).toBe(0); // outside stays empty
    expect(closed.mask[60 * 160 + 80]).toBe(1);
    expect(closed.mask[60 * 160 + 40]).toBe(1); // fills right up to the ring on the left
    expect(closed.bounds.w).toBeLessThan(110);
    expect(closed.count).toBeGreaterThan(Math.PI * 42 * 42 * 0.85);
  });

  it("still fills the outside when tapped outside, and small pockets plainly", () => {
    const img = brokenRing(160, 120, 45, 10);
    const out = floodMask(img, 160, 120, 3, 3, 40, 8)!;
    expect(out.mask[60 * 160 + 80]).toBe(0);
    expect(out.mask[119 * 160 + 159]).toBe(1);
    // A ring smaller than the gap: the tap is closer than `gap` to every line.
    const tiny = ring(40, 40, 5, 2);
    const pocket = floodMask(tiny, 40, 40, 20, 20, 40, 8)!;
    expect(pocket.mask[20 * 40 + 20]).toBe(1);
    expect(pocket.mask[0]).toBe(0);
  });
});
