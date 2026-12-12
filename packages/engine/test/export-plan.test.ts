import { describe, expect, it } from "vitest";
import { exportSize, exportTilePlan, MAX_EXPORT_PIXELS } from "../src/render/export";

describe("export tile plan", () => {
  it("covers the whole image exactly once with buffer-sized pieces", () => {
    const tiles = exportTilePlan(4096, 3000, 1, 2560, 1600);
    expect(tiles).toHaveLength(4);
    let area = 0;
    for (const t of tiles) {
      expect(t.w).toBeLessThanOrEqual(2560);
      expect(t.h).toBeLessThanOrEqual(1600);
      expect(t.canvasX).toBe(t.x);
      area += t.w * t.h;
    }
    expect(area).toBe(4096 * 3000);
    expect(tiles.at(-1)).toMatchObject({ x: 2560, y: 1600, w: 1536, h: 1400 });
  });

  it("maps pieces back to canvas coordinates at other scales", () => {
    const tiles = exportTilePlan(960, 540, 0.5, 500, 500);
    expect(tiles[1]).toMatchObject({ x: 500, canvasX: 1000, w: 460 });
  });

  it("keeps full size when it fits, and shrinks what the browser can't hold", () => {
    expect(exportSize(1920, 1080, 1)).toEqual({
      width: 1920,
      height: 1080,
      scale: 1,
      limited: false,
    });
    const big = exportSize(8192, 8192, 1);
    expect(big.limited).toBe(true);
    expect(big.width * big.height).toBeLessThanOrEqual(MAX_EXPORT_PIXELS);
    expect(big.width).toBe(4096);
  });
});
