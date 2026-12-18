import { describe, expect, it } from "vitest";
import { exportScale } from "@/lib/billing/export-policy";

describe("plan export resolution", () => {
  it("caps Free output at 2048 and Pro at 4096 on either orientation", () => {
    for (const [w, h] of [
      [8192, 4096],
      [4096, 8192],
    ]) {
      expect(Math.max(w, h) * exportScale(w, h, 1, false)).toBe(2048);
      expect(Math.max(w, h) * exportScale(w, h, 1, true)).toBe(4096);
    }
  });
  it("preserves small canvases and never upscales them", () => {
    expect(exportScale(400, 300, 1, true)).toBe(1);
    expect(exportScale(400, 300, 2, true)).toBe(1);
    expect(exportScale(400, 300, 0.5, false)).toBe(0.5);
    expect(8192 * exportScale(8192, 4096, 0.5, false)).toBe(1024);
  });
  it("refuses invalid scales", () => {
    for (const n of [NaN, Infinity, 0, -1]) expect(() => exportScale(400, 300, n, false)).toThrow();
  });
});
