import { describe, expect, it } from "vitest";
import { unavailableGpu } from "../src/caps/gpu";
import { pixelsMatch, toByte } from "../src/render/gl";

describe("GL helpers", () => {
  it("converts and clamps channels to bytes", () => {
    expect([0, 0.5, 1, -1, 2].map(toByte)).toEqual([0, 128, 255, 0, 255]);
  });

  it("compares readbacks with the documented 2/255 tolerance", () => {
    expect(pixelsMatch([204, 26, 76, 255], [204, 26, 77, 255])).toBe(true);
    expect(pixelsMatch([204, 26, 74, 255], [204, 26, 77, 255])).toBe(false);
    expect(pixelsMatch([1, 2, 3], [1, 2, 3, 4])).toBe(false);
  });

  it("an unavailable GPU reports nothing as supported", () => {
    const g = unavailableGpu("no webgl2");
    expect(g).toMatchObject({
      webgl2: false,
      unavailableReason: "no webgl2",
      halfFloatTarget: false,
      maxTextureSize: 0,
    });
  });
});
