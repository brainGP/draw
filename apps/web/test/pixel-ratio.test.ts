import { describe, expect, it } from "vitest";
import { overlayDpr, renderDpr, renderMaxDpr } from "@/lib/drawing/pixel-ratio";

const win = (dpr: number, coarse: boolean) =>
  ({
    devicePixelRatio: dpr,
    matchMedia: (q: string) => ({ matches: coarse && q === "(pointer: coarse)" }),
  }) as unknown as Window;

describe("render pixel ratio", () => {
  it("caps touch devices at 2× for the canvas and 1.5× for the live overlay", () => {
    const phone = win(3, true);
    expect(renderMaxDpr(phone)).toBe(2);
    expect(renderDpr(phone)).toBe(2);
    expect(overlayDpr(phone)).toBe(1.5);
  });

  it("leaves computers at full resolution", () => {
    const laptop = win(2.5, false);
    expect(renderMaxDpr(laptop)).toBe(Infinity);
    expect(renderDpr(laptop)).toBe(2.5);
    expect(overlayDpr(laptop)).toBe(2.5);
  });

  it("never raises a low ratio", () => {
    expect(renderDpr(win(1, true))).toBe(1);
    expect(overlayDpr(win(1, true))).toBe(1);
  });
});
