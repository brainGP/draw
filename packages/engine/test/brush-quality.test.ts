import { describe, expect, it } from "vitest";
import { BRUSH_PRESETS } from "../src/brush/presets";
import { paperGrain } from "../src/brush/grain";
import { strokeQuality } from "./fixtures/brush-quality";

/**
 * Every shipped brush draws an even stroke at every size, small and big, with a pen and with
 * a mouse: no row of round blotches along big pencils, no see-through holes. Texture comes
 * from the paper grain, which is pixel-sized and fixed on the canvas.
 */
describe("brush quality: even strokes from 3 px to 160 px", () => {
  const paint = BRUSH_PRESETS.filter((p) => p.kind === "paint");
  for (const p of paint)
    for (const input of ["pen", "mouse"] as const)
      it(`${p.id} (${input})`, () => {
        for (const size of [3, 12, 48, 160]) {
          const q = strokeQuality(p.params, size, input);
          const at = `${p.id} ${input} ${size} px`;
          // Ink doesn't come and go along the stroke in brush-sized blotches…
          expect(q.ink, `${at}: blotchy`).toBeLessThan(size >= 48 ? 0.07 : 0.2);
          if (size >= 160) expect(q.ink, `${at}: blotchy`).toBeLessThan(0.035);
          // …the edges don't bulge into a row of circles…
          expect(q.edge, `${at}: bumpy edge`).toBeLessThan(size >= 48 ? 0.03 : 0.13);
          // …and nowhere is (nearly) empty.
          expect(q.gap, `${at}: gap`).toBeGreaterThan(0.4);
        }
      }, 60_000);
});

describe("paper grain", () => {
  it("is fixed on the canvas, in 0–1, with both pits and peaks", () => {
    let lo = 1;
    let hi = 0;
    for (let y = 0; y < 64; y += 0.5)
      for (let x = 0; x < 64; x += 0.5) {
        const g = paperGrain(x, y, 1.5);
        expect(g).toBeGreaterThanOrEqual(0);
        expect(g).toBeLessThanOrEqual(1);
        lo = Math.min(lo, g);
        hi = Math.max(hi, g);
      }
    expect(lo).toBeLessThan(0.05);
    expect(hi).toBeGreaterThan(0.95);
    expect(paperGrain(10.25, 33.5, 1.5)).toBe(paperGrain(10.25, 33.5, 1.5));
  });
});
