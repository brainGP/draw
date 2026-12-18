import { describe, expect, it } from "vitest";
import {
  captionAt,
  fitsVertical,
  frameLayout,
  frameSize,
  inkOn,
  namesList,
  tagBox,
} from "@/lib/drawing/timelapse-layout";

describe("timelapse frame", () => {
  it("is full HD in the canvas's shape, or 9:16 when asked", () => {
    expect(frameSize(1920, 1080)).toEqual({ width: 1920, height: 1080 });
    expect(frameSize(1000, 1000)).toEqual({ width: 1080, height: 1080 });
    expect(frameSize(1080, 1920)).toEqual({ width: 1080, height: 1920 });
    for (const [w, h] of [
      [1920, 1080],
      [1000, 1000],
      [1080, 1920],
    ])
      expect(frameSize(w, h, "vertical")).toEqual({ width: 1080, height: 1920 });
    expect(fitsVertical(1080, 1920)).toBe(true);
    expect(fitsVertical(1920, 1080)).toBe(false);
  });

  it("keeps the canvas and caption out of the social apps' top and bottom bands", () => {
    const frame = frameSize(1920, 1080, "vertical");
    for (const [w, h] of [
      [1920, 1080],
      [1000, 1000],
      [1080, 1920],
    ]) {
      const L = frameLayout(frame, w, h);
      expect(L.art.y).toBeGreaterThanOrEqual(frame.height / 8 - 1);
      // The caption is 150 px under the canvas.
      expect(L.captionTop + 150).toBeLessThanOrEqual(frame.height - frame.height / 6 + 1);
      expect(L.art.x).toBeGreaterThanOrEqual(56);
      expect(L.art.x + L.art.w).toBeLessThanOrEqual(frame.width - 56);
      // Even sizes for the encoder, and the canvas's shape kept.
      expect(L.art.w % 2).toBe(0);
      expect(L.art.h % 2).toBe(0);
      expect(L.art.w / L.art.h).toBeCloseTo(w / h, 1);
    }
  });

  it("lays a wide frame out as before", () => {
    const L = frameLayout({ width: 1920, height: 1080 }, 1920, 1080);
    expect(L.u).toBe(1);
    expect(L.art.y).toBeGreaterThanOrEqual(56);
    expect(L.captionTop + 150).toBeLessThanOrEqual(1080);
  });
});

describe("timelapse captions", () => {
  it("names who's drawing, then everyone", () => {
    const plan = {
      turns: [
        { by: "a", fromFrame: 15 },
        { by: "b", fromFrame: 60 },
      ],
      holdFrom: 100,
    };
    expect(captionAt(plan, 20)).toEqual({ kind: "turn", by: "a", index: 0 });
    expect(captionAt(plan, 60)).toEqual({ kind: "turn", by: "b", index: 1 });
    expect(captionAt(plan, 100)).toEqual({ kind: "end" });
    expect(namesList(["Ada", "Bo", "Cy"])).toBe("Ada, Bo and Cy");
  });
});

describe("the name tag at the pen", () => {
  const L = frameLayout({ width: 1920, height: 1080 }, 1920, 1080);
  const inside = (b: ReturnType<typeof tagBox>) =>
    b.x >= L.art.x &&
    b.y >= L.art.y &&
    b.x + b.w <= L.art.x + L.art.w &&
    b.y + b.h <= L.art.y + L.art.h;

  it("sits just right of and below the pen", () => {
    const b = tagBox(L, { x: 400, y: 300 }, 80);
    expect(b.px).toBeCloseTo(L.art.x + 400 * L.art.scale);
    expect(b.py).toBeCloseTo(L.art.y + 300 * L.art.scale);
    expect(b.x).toBeGreaterThan(b.px);
    expect(b.y).toBeGreaterThan(b.py);
    expect(inside(b)).toBe(true);
  });

  it("moves to the other side near the edges, and never leaves the canvas", () => {
    const br = tagBox(L, { x: 1915, y: 1075 }, 120);
    expect(br.x + br.w).toBeLessThan(br.px);
    expect(br.y + br.h).toBeLessThan(br.py);
    for (const pen of [
      { x: 0, y: 0 },
      { x: 1920, y: 0 },
      { x: 0, y: 1080 },
      { x: -500, y: 5000 },
    ])
      expect(inside(tagBox(L, pen, 200))).toBe(true);
  });

  it("writes the name in black or white, whichever reads on the colour", () => {
    expect(inkOn("#ffd84d")).toBe("#101014");
    expect(inkOn("#101014")).toBe("#ffffff");
    expect(inkOn("#1f4fd6")).toBe("#ffffff");
    expect(inkOn("not a colour")).toBe("#101014");
  });
});
