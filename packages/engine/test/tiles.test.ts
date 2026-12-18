import { describe, expect, it } from "vitest";
import {
  eachTile,
  tierTileBudget,
  tileGrid,
  intersectRect,
  previewArea,
  tilesCovering,
  tilesInRect,
  TileResidency,
  TILES_PER_PAGE,
} from "../src/render/tiles";

describe("tile grid", () => {
  it("lists only tiles inside the canvas that intersect the rect", () => {
    expect(tileGrid(1000, 600)).toEqual({ cols: 4, rows: 3 });
    expect(tilesInRect({ x: 0, y: 0, w: 256, h: 256 }, 1000, 600)).toEqual({
      tx0: 0,
      ty0: 0,
      tx1: 0,
      ty1: 0,
    });
    expect(tilesInRect({ x: 255, y: 255, w: 2, h: 2 }, 1000, 600)).toEqual({
      tx0: 0,
      ty0: 0,
      tx1: 1,
      ty1: 1,
    });
    expect(tilesInRect({ x: -500, y: -500, w: 5000, h: 5000 }, 1000, 600)).toEqual({
      tx0: 0,
      ty0: 0,
      tx1: 3,
      ty1: 2,
    });
    expect(tilesInRect({ x: 1000, y: 0, w: 10, h: 10 }, 1000, 600)).toBeNull();
    expect(tilesInRect({ x: -20, y: 0, w: 20, h: 10 }, 1000, 600)).toBeNull();
    expect([...eachTile(tilesInRect({ x: 300, y: 10, w: 300, h: 300 }, 1000, 600))]).toEqual([
      [1, 0],
      [2, 0],
      [1, 1],
      [2, 1],
    ]);
  });

  it("derives tile budgets (with mips) from the tier GPU budgets", () => {
    expect(tierTileBudget("T2")).toBe(1535);
    expect(tierTileBudget("T3")).toBe(767);
    expect(tierTileBudget("T1")).toBeGreaterThan(tierTileBudget("T2"));
    expect(tierTileBudget("T4")).toBeLessThan(tierTileBudget("T3"));
  });
});

describe("tile residency (LRU within budget)", () => {
  it("hands out slots page by page, then evicts the least recently used unpinned tile", () => {
    const r = new TileResidency(3);
    const none = new Set<string>();
    expect(r.allocate("a", 1, none)).toEqual({ slot: { page: 0, index: 0 }, evicted: null });
    r.allocate("b", 2, none);
    r.allocate("c", 3, none);
    r.touch("a", 4);
    const d = r.allocate("d", 5, none);
    expect(d?.evicted).toBe("b");
    expect(d?.slot).toEqual({ page: 0, index: 1 });
    expect(r.evictions).toBe(1);
    expect(r.get("b")).toBeNull();
  });

  it("never evicts pinned tiles; reports no space when all are pinned", () => {
    const r = new TileResidency(2);
    r.allocate("a", 1, new Set());
    r.allocate("b", 1, new Set());
    expect(r.allocate("c", 2, new Set(["a", "b"]))).toBeNull();
    expect(r.allocate("c", 2, new Set(["a"]))?.evicted).toBe("b");
  });

  it("reuses a resident tile's own slot and recycles released slots", () => {
    const r = new TileResidency(200);
    for (let i = 0; i < TILES_PER_PAGE + 1; i++) r.allocate(`t${i}`, 0, new Set());
    expect(r.get(`t${TILES_PER_PAGE}`)).toEqual({ page: 1, index: 0 });
    expect(r.pagesNeeded).toBe(2);
    expect(r.allocate("t3", 9, new Set())?.slot).toEqual({ page: 0, index: 3 });
    r.release("t5");
    expect(r.allocate("new", 9, new Set())?.slot).toEqual({ page: 0, index: 5 });
    r.clear();
    expect(r.size).toBe(0);
    expect(() => new TileResidency(0)).toThrow();
  });
});

describe("selection preview area (past the canvas edges)", () => {
  it("allows distant image references without changing paint pasteboard bounds", () => {
    const sources = [{ x: -5000, y: 0, w: 10, h: 10 }];
    expect(previewArea(sources, 800, 600)).toBeNull();
    expect(previewArea(sources, 800, 600, false)).toEqual({ x: -5000, y: 0, w: 10, h: 10 });
  });
  // Regression: a selection moved partly off the canvas, put down, then picked up again was
  // previewed clipped to the canvas, so the part brought back in was invisible until Done.
  it("keeps what lies off the canvas, within one canvas size of it", () => {
    const area = previewArea([{ x: -120, y: 40, w: 200, h: 30 }], 800, 600);
    expect(area).toEqual({ x: -120, y: 40, w: 200, h: 30 });
    expect([...eachTile(tilesCovering(area!))]).toEqual([
      [-1, 0],
      [0, 0],
    ]);
    // The old canvas-only tiles lose the left part entirely.
    expect([...eachTile(tilesInRect(area!, 800, 600))]).toEqual([[0, 0]]);
  });

  it("shows something wholly off the canvas, and stops at the pasteboard's edge", () => {
    expect(previewArea([{ x: 900.5, y: -50.2, w: 40, h: 20 }], 800, 600)).toEqual({
      x: 900,
      y: -51,
      w: 41,
      h: 21,
    });
    expect(previewArea([{ x: -5000, y: 0, w: 10, h: 10 }], 800, 600)).toBeNull();
    expect(previewArea([{ x: -5000, y: 0, w: 9000, h: 10 }], 800, 600)).toEqual({
      x: -800,
      y: 0,
      w: 2400,
      h: 10,
    });
    expect(previewArea([], 800, 600)).toBeNull();
  });

  it("clips one source to the area", () => {
    expect(intersectRect({ x: 0, y: 0, w: 10, h: 10 }, { x: 5, y: -5, w: 10, h: 10 })).toEqual({
      x: 5,
      y: 0,
      w: 5,
      h: 5,
    });
    expect(tilesCovering({ x: 0, y: 0, w: 0, h: 5 })).toBeNull();
  });
});
