/**
 * View camera (docs/DRAWING_ENGINE_DESIGN.md §4.7). Pure math, no DOM.
 *
 * The camera maps canvas px to *view* px (CSS px of the canvas element, origin top-left, y down):
 *   view = T(tx, ty) · R(rotation) · S(scale) · F(flipX) · canvas
 * The renderer multiplies by the device pixel ratio separately, so the camera never depends on
 * the screen's resolution and the document never depends on the camera.
 */

export type Camera = {
  /** View px per canvas px (1 = 100%). */
  scale: number;
  /** Radians, clockwise on screen (y points down). */
  rotation: number;
  /** View-only horizontal flip (mirrors around the canvas's vertical axis through x = 0). */
  flipX: boolean;
  tx: number;
  ty: number;
};

/** 2D affine as [a, b, c, d, e, f]: x' = a·x + c·y + e, y' = b·x + d·y + f. */
export type Mat = [number, number, number, number, number, number];
export type Vec = { x: number; y: number };
export type Size = { w: number; h: number };
export type Rect = { x: number; y: number; w: number; h: number };

export const MIN_SCALE = 0.01;
export const MAX_SCALE = 64;
/** Zoom presets in percent (Engine §4.7). */
export const ZOOM_STEPS = [
  1, 2, 3, 5, 8, 12.5, 16.7, 25, 33, 50, 67, 100, 150, 200, 300, 400, 600, 800, 1200, 1600, 3200,
  6400,
] as const;
export const ROTATION_SNAP = Math.PI / 12; // 15°

export const IDENTITY_CAMERA: Camera = { scale: 1, rotation: 0, flipX: false, tx: 0, ty: 0 };

export const clampScale = (s: number) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, s));

export function cameraMatrix(c: Camera): Mat {
  const cos = Math.cos(c.rotation);
  const sin = Math.sin(c.rotation);
  const fx = c.flipX ? -1 : 1;
  return [c.scale * cos * fx, c.scale * sin * fx, -c.scale * sin, c.scale * cos, c.tx, c.ty];
}

export function invert(m: Mat): Mat {
  const [a, b, c, d, e, f] = m;
  const det = a * d - b * c;
  if (det === 0) throw new Error("singular matrix");
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
}

export function apply(m: Mat, p: Vec): Vec {
  return { x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] };
}

/** m1 · m2 (apply m2 first). */
export function multiply(m1: Mat, m2: Mat): Mat {
  const [a, b, c, d, e, f] = m1;
  const [A, B, C, D, E, F] = m2;
  return [
    a * A + c * B,
    b * A + d * B,
    a * C + c * D,
    b * C + d * D,
    a * E + c * F + e,
    b * E + d * F + f,
  ];
}

export const canvasToView = (c: Camera, p: Vec) => apply(cameraMatrix(c), p);
export const viewToCanvas = (c: Camera, p: Vec) => apply(invert(cameraMatrix(c)), p);

/** Zooms to `scale` keeping the canvas point under `at` (view px) fixed. */
export function zoomAt(c: Camera, at: Vec, scale: number): Camera {
  const anchor = viewToCanvas(c, at);
  const next = { ...c, scale: clampScale(scale) };
  const moved = canvasToView(next, anchor);
  return { ...next, tx: next.tx + at.x - moved.x, ty: next.ty + at.y - moved.y };
}

export const panBy = (c: Camera, dx: number, dy: number): Camera => ({
  ...c,
  tx: c.tx + dx,
  ty: c.ty + dy,
});

/** Rotates to `rotation` around `at` (view px). With `snap`, rounds to 15° steps. */
export function rotateAt(c: Camera, at: Vec, rotation: number, snap = false): Camera {
  const r = snap ? Math.round(rotation / ROTATION_SNAP) * ROTATION_SNAP : rotation;
  const anchor = viewToCanvas(c, at);
  const next = { ...c, rotation: r };
  const moved = canvasToView(next, anchor);
  return { ...next, tx: next.tx + at.x - moved.x, ty: next.ty + at.y - moved.y };
}

/** Flips the view horizontally around `at`, keeping that point fixed. */
export function flipAt(c: Camera, at: Vec): Camera {
  const anchor = viewToCanvas(c, at);
  const next = { ...c, flipX: !c.flipX };
  const moved = canvasToView(next, anchor);
  return { ...next, tx: next.tx + at.x - moved.x, ty: next.ty + at.y - moved.y };
}

/** Centers the canvas (keeping the camera's rotation and flip) at the given scale. */
export function centered(c: Camera, view: Size, canvas: Size, scale: number): Camera {
  const next = { ...c, scale: clampScale(scale), tx: 0, ty: 0 };
  const mid = canvasToView(next, { x: canvas.w / 2, y: canvas.h / 2 });
  return { ...next, tx: view.w / 2 - mid.x, ty: view.h / 2 - mid.y };
}

/** Rotated canvas extent in view px at scale 1. */
function rotatedExtent(canvas: Size, rotation: number): Size {
  const cos = Math.abs(Math.cos(rotation));
  const sin = Math.abs(Math.sin(rotation));
  return { w: canvas.w * cos + canvas.h * sin, h: canvas.w * sin + canvas.h * cos };
}

/** "Fit": the whole canvas visible with `padding` view px around it. */
export function fitCamera(view: Size, canvas: Size, padding = 24, base: Camera = IDENTITY_CAMERA) {
  const e = rotatedExtent(canvas, base.rotation);
  const s = Math.min((view.w - 2 * padding) / e.w, (view.h - 2 * padding) / e.h);
  return centered(base, view, canvas, s > 0 ? s : MIN_SCALE);
}

/** "Fill": the canvas covers the view. */
export function fillCamera(view: Size, canvas: Size, base: Camera = IDENTITY_CAMERA) {
  const e = rotatedExtent(canvas, base.rotation);
  return centered(base, view, canvas, Math.max(view.w / e.w, view.h / e.h));
}

/** Next preset zoom (percent steps) above or below the current scale. */
export function stepZoom(scale: number, dir: 1 | -1): number {
  const pct = scale * 100;
  const eps = 1e-6;
  if (dir > 0) {
    const next = ZOOM_STEPS.find((s) => s > pct + eps);
    return (next ?? ZOOM_STEPS[ZOOM_STEPS.length - 1]) / 100;
  }
  const prev = [...ZOOM_STEPS].reverse().find((s) => s < pct - eps);
  return (prev ?? ZOOM_STEPS[0]) / 100;
}

/** Canvas-space bounding box of the view rectangle (conservative when rotated). */
export function visibleCanvasRect(c: Camera, view: Size): Rect {
  const inv = invert(cameraMatrix(c));
  const pts = [
    apply(inv, { x: 0, y: 0 }),
    apply(inv, { x: view.w, y: 0 }),
    apply(inv, { x: 0, y: view.h }),
    apply(inv, { x: view.w, y: view.h }),
  ];
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

/** True when canvas px map 1:1 onto device px (no rotation, integer offsets): exact sampling. */
export function isPixelAligned(c: Camera, dpr: number): boolean {
  const s = c.scale * dpr;
  const r = ((c.rotation % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  const near = (v: number) => Math.abs(v - Math.round(v)) < 1e-6;
  return Math.abs(s - 1) < 1e-9 && r < 1e-9 && !c.flipX && near(c.tx * dpr) && near(c.ty * dpr);
}
