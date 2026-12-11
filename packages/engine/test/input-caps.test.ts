import { describe, expect, it } from "vitest";
import { detectInputApis, unobservedPen } from "../src/caps/input";

class FullPointerEvent {
  getCoalescedEvents() {}
  getPredictedEvents() {}
  get altitudeAngle() {
    return 0;
  }
  get azimuthAngle() {
    return 0;
  }
}

describe("input capability detection", () => {
  it("reports API presence from the environment, not from the browser name", () => {
    const caps = detectInputApis({
      PointerEvent: FullPointerEvent,
      onpointerrawupdate: null,
      matchMedia: (q) => ({ matches: q === "(any-pointer: fine)" || q === "(any-hover: hover)" }),
      navigator: { maxTouchPoints: 5 },
      devicePixelRatio: 2,
    });
    expect(caps).toEqual({
      pointerEvents: true,
      coalescedEvents: true,
      predictedEvents: true,
      pointerRawUpdate: true,
      altitudeAzimuth: true,
      pointerFine: true,
      pointerCoarse: false,
      anyHover: true,
      maxTouchPoints: 5,
      devicePixelRatio: 2,
    });
  });

  it("reports missing APIs as absent instead of guessing", () => {
    const caps = detectInputApis({ PointerEvent: class {} });
    expect(caps).toMatchObject({
      pointerEvents: true,
      coalescedEvents: false,
      predictedEvents: false,
      pointerRawUpdate: false,
      altitudeAzimuth: false,
      maxTouchPoints: 0,
      devicePixelRatio: 1,
    });
    expect(detectInputApis({}).pointerEvents).toBe(false);
  });

  it("never claims pen pressure, tilt, twist or hover before a pen is observed", () => {
    expect(unobservedPen()).toEqual({
      seen: false,
      pressure: "unknown",
      tilt: "unknown",
      twist: "unknown",
      hover: "unknown",
    });
  });
});
