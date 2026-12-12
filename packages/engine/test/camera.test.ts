import { describe, expect, it } from "vitest";
import {
  canvasToView,
  clampScale,
  fillCamera,
  fitCamera,
  flipAt,
  IDENTITY_CAMERA,
  invert,
  isPixelAligned,
  multiply,
  cameraMatrix,
  panBy,
  rotateAt,
  stepZoom,
  viewToCanvas,
  visibleCanvasRect,
  zoomAt,
  MAX_SCALE,
  MIN_SCALE,
  type Camera,
} from "../src/camera/camera";
import { backingStoreSize, MAX_BACKING_SIDE } from "../src/camera/viewport";

const close = (a: { x: number; y: number }, b: { x: number; y: number }) => {
  expect(a.x).toBeCloseTo(b.x, 6);
  expect(a.y).toBeCloseTo(b.y, 6);
};

describe("camera", () => {
  const cams: Camera[] = [
    IDENTITY_CAMERA,
    { scale: 2.5, rotation: 0.3, flipX: false, tx: 40, ty: -12 },
    { scale: 0.07, rotation: -2.1, flipX: true, tx: 300, ty: 200 },
  ];

  it("view ↔ canvas mapping round-trips for scale, rotation and flip", () => {
    for (const c of cams) {
      for (const p of [
        { x: 0, y: 0 },
        { x: 123.25, y: -7 },
        { x: 4096, y: 8192 },
      ]) {
        close(viewToCanvas(c, canvasToView(c, p)), p);
      }
      const m = cameraMatrix(c);
      const id = multiply(m, invert(m));
      [1, 0, 0, 1, 0, 0].forEach((v, i) => expect(id[i]).toBeCloseTo(v, 9));
    }
  });

  it("zooming, rotating and flipping keep the anchor point fixed", () => {
    const at = { x: 311, y: 177 };
    for (const c of cams) {
      const anchor = viewToCanvas(c, at);
      close(canvasToView(zoomAt(c, at, c.scale * 3.3), anchor), at);
      close(canvasToView(rotateAt(c, at, c.rotation + 1), anchor), at);
      close(canvasToView(flipAt(c, at), anchor), at);
    }
    expect(
      rotateAt(IDENTITY_CAMERA, { x: 0, y: 0 }, (17 * Math.PI) / 180, true).rotation,
    ).toBeCloseTo(Math.PI / 12, 9);
  });

  it("clamps zoom to 1%–6400% and steps through the documented presets", () => {
    expect(clampScale(0)).toBe(MIN_SCALE);
    expect(clampScale(1e9)).toBe(MAX_SCALE);
    expect(stepZoom(1, 1)).toBe(1.5);
    expect(stepZoom(1, -1)).toBe(0.67);
    expect(stepZoom(1.2, 1)).toBe(1.5);
    expect(stepZoom(64, 1)).toBe(64);
    expect(stepZoom(0.01, -1)).toBe(0.01);
    expect(zoomAt(IDENTITY_CAMERA, { x: 0, y: 0 }, 1000).scale).toBe(MAX_SCALE);
  });

  it("fit shows the whole canvas centered; fill covers the view", () => {
    const view = { w: 1000, h: 600 };
    const canvas = { w: 4000, h: 2000 };
    const fit = fitCamera(view, canvas, 20);
    expect(fit.scale).toBeCloseTo(Math.min(960 / 4000, 560 / 2000), 9);
    close(canvasToView(fit, { x: 2000, y: 1000 }), { x: 500, y: 300 });
    const r = visibleCanvasRect(fit, view);
    expect(r.x).toBeLessThan(0);
    expect(r.x + r.w).toBeGreaterThan(4000);
    const fill = fillCamera(view, canvas);
    expect(fill.scale).toBeCloseTo(0.3, 9);
    const rotated = fitCamera(view, canvas, 0, { ...IDENTITY_CAMERA, rotation: Math.PI / 2 });
    expect(rotated.scale).toBeCloseTo(Math.min(1000 / 2000, 600 / 4000), 9);
  });

  it("visible rect covers the rotated view (conservative AABB)", () => {
    const c = rotateAt(IDENTITY_CAMERA, { x: 50, y: 50 }, Math.PI / 4);
    const r = visibleCanvasRect(c, { w: 100, h: 100 });
    expect(r.w).toBeCloseTo(100 * Math.SQRT2, 6);
    for (const p of [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 0, y: 100 },
      { x: 100, y: 100 },
    ]) {
      const q = viewToCanvas(c, p);
      expect(q.x).toBeGreaterThanOrEqual(r.x - 1e-9);
      expect(q.x).toBeLessThanOrEqual(r.x + r.w + 1e-9);
    }
  });

  it("detects pixel-aligned cameras (exact 1:1 sampling) per DPR", () => {
    expect(isPixelAligned(IDENTITY_CAMERA, 1)).toBe(true);
    expect(isPixelAligned(panBy(IDENTITY_CAMERA, 3, 4), 1)).toBe(true);
    expect(isPixelAligned(panBy(IDENTITY_CAMERA, 0.5, 0), 1)).toBe(false);
    expect(isPixelAligned({ ...IDENTITY_CAMERA, scale: 0.5, tx: 0.5 }, 2)).toBe(true);
    expect(isPixelAligned({ ...IDENTITY_CAMERA, rotation: 0.1 }, 1)).toBe(false);
    expect(isPixelAligned({ ...IDENTITY_CAMERA, flipX: true }, 1)).toBe(false);
  });
});

describe("HiDPI backing store", () => {
  it("uses the exact device-pixel box when the browser reports it", () => {
    expect(backingStoreSize(300.5, 200, 2, { w: 601, h: 400 })).toMatchObject({
      deviceW: 601,
      deviceH: 400,
      dpr: 2,
      capped: false,
    });
  });
  it("ignores a device box that disagrees with CSS × DPR (seen under DPR emulation)", () => {
    expect(backingStoreSize(760, 560, 2, { w: 760, h: 560 })).toMatchObject({
      deviceW: 1520,
      deviceH: 1120,
    });
  });
  it("falls back to rounded CSS size × DPR", () => {
    expect(backingStoreSize(333.3, 100, 1.5)).toMatchObject({ deviceW: 500, deviceH: 150 });
  });
  it("caps the drawing buffer at 4096² by reducing the effective DPR", () => {
    const s = backingStoreSize(3000, 1000, 2);
    expect(s.capped).toBe(true);
    expect(s.deviceW).toBeLessThanOrEqual(MAX_BACKING_SIDE);
    expect(s.dpr).toBeCloseTo(4096 / 3000, 9);
    expect(s.deviceH).toBe(Math.round(1000 * s.dpr));
  });
  it("never produces a zero-sized or NaN buffer", () => {
    expect(backingStoreSize(0, 0, NaN)).toMatchObject({ deviceW: 1, deviceH: 1, dpr: 1 });
  });
});
