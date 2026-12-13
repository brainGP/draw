import { describe, expect, it } from "vitest";
import {
  ap,
  dragTransform,
  flip,
  frameInView,
  handleCursor,
  handlesInView,
  hitHandle,
  IDENTITY,
  insideFrame,
  isIdentity,
  rectFrom,
  turn,
  type Affine,
} from "@/lib/drawing/selection";
import { fitSide, layerNameFor, placement, shrinkFactor } from "@/lib/drawing/image-import";

const base = { x: 100, y: 100, w: 200, h: 100 };
const view: Affine = [1, 0, 0, 1, 0, 0];
const close = (a: { x: number; y: number }, b: { x: number; y: number }) => {
  expect(a.x).toBeCloseTo(b.x, 6);
  expect(a.y).toBeCloseTo(b.y, 6);
};

describe("selection frame", () => {
  it("handles sit on the frame; small frames drop the edge handles", () => {
    const hs = handlesInView(base, IDENTITY, view);
    expect(hs.map((h) => h.id).sort()).toEqual(
      ["e", "n", "ne", "nw", "rotate", "s", "se", "sw", "w"].sort(),
    );
    close(
      hs.find((h) => h.id === "se")!,
      { x: 300, y: 200 },
    );
    const rot = hs.find((h) => h.id === "rotate")!;
    expect(rot.x).toBeCloseTo(200);
    expect(rot.y).toBeLessThan(100);
    const thin = handlesInView({ x: 0, y: 0, w: 300, h: 20 }, IDENTITY, view).map((h) => h.id);
    expect(thin).not.toContain("n");
    expect(thin).not.toContain("e");
    expect(thin).toContain("nw");
  });

  it("hit tests handles and the inside, through zoom and turns", () => {
    const zoom: Affine = [2, 0, 0, 2, 10, 10];
    const hs = handlesInView(base, IDENTITY, zoom);
    expect(hitHandle(hs, { x: 610 + 3, y: 410 - 2 })).toBe("se");
    expect(hitHandle(hs, { x: 400, y: 300 })).toBeNull();
    expect(insideFrame(base, IDENTITY, zoom, { x: 400, y: 300 })).toBe(true);
    const m = turn(base, IDENTITY, 90);
    // Turned 90° about its centre (200, 150): the 200-wide frame now stands 200 tall.
    const f = frameInView(base, m, view);
    const ys = f.map((p) => p.y);
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(200);
    expect(insideFrame(base, m, view, { x: 200, y: 60 })).toBe(true);
    expect(insideFrame(base, m, view, { x: 290, y: 150 })).toBe(false);
  });
});

describe("dragging", () => {
  it("move follows the pointer", () => {
    const m = dragTransform("move", base, IDENTITY, { x: 150, y: 150 }, { x: 170, y: 140 });
    close(ap(m, { x: 100, y: 100 }), { x: 120, y: 90 });
  });

  it("a corner scales about the opposite corner, keeping proportions unless free", () => {
    const m = dragTransform("se", base, IDENTITY, { x: 300, y: 200 }, { x: 500, y: 300 });
    close(ap(m, { x: 100, y: 100 }), { x: 100, y: 100 }); // anchor stays
    close(ap(m, { x: 300, y: 200 }), { x: 500, y: 300 }); // 2× both ways
    const free = dragTransform(
      "se",
      base,
      IDENTITY,
      { x: 300, y: 200 },
      { x: 500, y: 200 },
      {
        free: true,
      },
    );
    close(ap(free, { x: 300, y: 200 }), { x: 500, y: 200 });
  });

  it("an edge scales one axis; grabbing off-centre doesn't jump", () => {
    const m = dragTransform("e", base, IDENTITY, { x: 303, y: 150 }, { x: 403, y: 170 });
    close(ap(m, { x: 300, y: 200 }), { x: 400, y: 200 });
    close(ap(m, { x: 100, y: 100 }), { x: 100, y: 100 });
  });

  it("scaling follows a turned frame", () => {
    const m0 = turn(base, IDENTITY, 90);
    const se = ap(m0, { x: 300, y: 200 });
    const dir = { x: se.x - ap(m0, { x: 100, y: 100 }).x, y: se.y - ap(m0, { x: 100, y: 100 }).y };
    const m = dragTransform("se", base, m0, se, { x: se.x + dir.x, y: se.y + dir.y });
    close(ap(m, { x: 300, y: 200 }), { x: se.x + dir.x, y: se.y + dir.y });
  });

  it("rotate turns about the centre; shift snaps to 15°", () => {
    const c = { x: 200, y: 150 };
    const m = dragTransform("rotate", base, IDENTITY, { x: 200, y: 50 }, { x: 300, y: 150 });
    close(ap(m, c), c);
    expect((Math.atan2(m[1], m[0]) * 180) / Math.PI).toBeCloseTo(90);
    const snapped = dragTransform(
      "rotate",
      base,
      IDENTITY,
      { x: 200, y: 50 },
      { x: 290, y: 60 },
      {
        snap: true,
      },
    );
    const deg = (Math.atan2(snapped[1], snapped[0]) * 180) / Math.PI;
    expect(Math.abs(deg % 15)).toBeCloseTo(0);
  });

  it("flip twice is no change; rectFrom orders corners", () => {
    expect(isIdentity(flip(base, flip(base, IDENTITY, "h"), "h"))).toBe(true);
    expect(rectFrom({ x: 10, y: 50 }, { x: 0, y: 20 })).toEqual({ x: 0, y: 20, w: 10, h: 30 });
    expect(handleCursor("e", 0)).toBe("ew-resize");
    expect(handleCursor("e", 90)).toBe("ns-resize");
  });
});

describe("image import sizing", () => {
  it("fits the long side and never enlarges", () => {
    expect(fitSide(4000, 3000, 2048)).toEqual({ w: 2048, h: 1536 });
    expect(fitSide(300, 200, 2048)).toEqual({ w: 300, h: 200 });
    expect(shrinkFactor(3_200_000, 800_000)).toBeCloseTo(0.46);
    expect(shrinkFactor(10, 800_000)).toBe(0.95);
  });

  it("places pictures centred, at their own size when they fit (on whole pixels)", () => {
    expect(placement(201, 101, 1000, 800)).toEqual([1, 0, 0, 1, 400, 350]);
    const big = placement(2000, 1000, 1000, 800);
    expect(big[0]).toBeCloseTo(0.4);
    expect(big[4]).toBeCloseTo(100);
    expect(big[5]).toBeCloseTo(200);
    expect(layerNameFor("Holiday photo.JPEG")).toBe("Holiday photo");
    expect(layerNameFor(".png")).toBe("Image");
  });
});
