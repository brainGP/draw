import { newId } from "../core/id";
import type { ShapeOp } from "../doc/types";
import { polygonBBox, polygonPoints, SHAPE_UNITS } from "../render/polygon";

export type ShapeKind = "line" | "rectangle" | "triangle" | "pentagon";
export type ShapePoint = { x: number; y: number };

/** Convex contour, offset by canvas pixels (positive = inward). */
function offset(points: ShapePoint[], distance: number): ShapePoint[] {
  return points.map((p, i) => {
    const a = points[(i + points.length - 1) % points.length];
    const b = points[(i + 1) % points.length];
    const al = Math.hypot(p.x - a.x, p.y - a.y);
    const bl = Math.hypot(b.x - p.x, b.y - p.y);
    const ax = -(p.y - a.y) / al;
    const ay = (p.x - a.x) / al;
    const bx = -(b.y - p.y) / bl;
    const by = (b.x - p.x) / bl;
    let k = distance / (1 + ax * bx + ay * by);
    // Bound acute outer corners (a very skinny triangle must not create a huge bbox).
    const length = Math.hypot(ax + bx, ay + by);
    if (distance < 0 && Math.abs(k) * length > Math.abs(distance) * 4) {
      k = (-Math.abs(distance) * 4) / length;
    }
    return { x: p.x + (ax + bx) * k, y: p.y + (ay + by) * k };
  });
}

/**
 * Existing schema-v1 filled polygons encode both solid shapes and hollow outlines.
 * Opposite winding preserves the hole; doubled bridge edges cancel exactly. This keeps
 * GPU/CPU rendering, transforms, replay and older clients on the existing polygon path.
 */
export function shapeContour(
  kind: ShapeKind,
  from: ShapePoint,
  to: ShapePoint,
  width: number,
  filled = false,
  constrain = false,
): number[] | null {
  if (![from.x, from.y, to.x, to.y, width].every(Number.isFinite)) return null;
  if (width < 0.25 || width > 100) return null;
  let dx = to.x - from.x;
  let dy = to.y - from.y;
  // Duration and zoom are irrelevant: even a subpixel drag has round-cap coverage.
  // A true click remains a no-op, but must not be confused with a short line.
  if (dx === 0 && dy === 0) return null;
  if (constrain) {
    if (kind === "line") {
      const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
      const length = Math.hypot(dx, dy);
      dx = Math.cos(angle) * length;
      dy = Math.sin(angle) * length;
    } else {
      const size = Math.max(Math.abs(dx), Math.abs(dy));
      dx = (dx < 0 ? -1 : 1) * size;
      dy = (dy < 0 ? -1 : 1) * size;
    }
  }
  let points: ShapePoint[];
  if (kind === "line") {
    // Round-ended capsule, independent of pressure and input device.
    const angle = Math.atan2(dy, dx);
    points = [];
    for (const [cx, cy, start] of [
      [from.x + dx, from.y + dy, angle - Math.PI / 2],
      [from.x, from.y, angle + Math.PI / 2],
    ]) {
      for (let i = 0; i <= 12; i++) {
        const a = start + (i * Math.PI) / 12;
        points.push({ x: cx + (Math.cos(a) * width) / 2, y: cy + (Math.sin(a) * width) / 2 });
      }
    }
  } else {
    const x = Math.min(from.x, from.x + dx);
    const y = Math.min(from.y, from.y + dy);
    const w = Math.abs(dx);
    const h = Math.abs(dy);
    if (w === 0 || h === 0) return null;
    if (kind === "rectangle") {
      points = [
        { x, y },
        { x: x + w, y },
        { x: x + w, y: y + h },
        { x, y: y + h },
      ];
    } else {
      const sides = kind === "triangle" ? 3 : 5;
      points = Array.from({ length: sides }, (_, i) => {
        const a = -Math.PI / 2 + (i * Math.PI * 2) / sides;
        return { x: x + w / 2 + (Math.cos(a) * w) / 2, y: y + h / 2 + (Math.sin(a) * h) / 2 };
      });
    }
    if (!filled) {
      const outer = offset(points, -width / 2);
      const inner = offset(points, width / 2);
      // If the inset collapses, render the entire outline footprint rather than inverted holes.
      const validHole = inner.every((p) =>
        points.every((a, i) => {
          const b = points[(i + 1) % points.length];
          return (
            (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x) >=
            (width / 2) * Math.hypot(b.x - a.x, b.y - a.y) - 1e-6
          );
        }),
      );
      points = validHole
        ? [...outer, outer[0], inner[0], ...inner.slice(1).reverse(), inner[0], outer[0]]
        : outer;
    }
  }
  const result = points.flatMap((p) => [
    Math.round(p.x * SHAPE_UNITS),
    Math.round(p.y * SHAPE_UNITS),
  ]);
  if (!result.every((v) => Number.isSafeInteger(v) && Math.abs(v) < 2 ** 31 - 1)) return null;
  // Quantization can collapse very small filled shapes. Do not persist invisible geometry.
  // Use coordinates relative to the first vertex to avoid cancellation far from the origin.
  let area = 0;
  for (let i = 0; i < result.length; i += 2) {
    const j = (i + 2) % result.length;
    area +=
      (result[i] - result[0]) * (result[j + 1] - result[1]) -
      (result[j] - result[0]) * (result[i + 1] - result[1]);
  }
  return area !== 0 && Number.isFinite(area) ? result : null;
}

export function geometricShapeOp(
  pts: number[],
  color: number,
  author: string,
  opacity = 1,
): ShapeOp {
  const m: ShapeOp["m"] = [1, 0, 0, 1, 0, 0];
  return {
    v: 1,
    id: newId(),
    by: author,
    t: Date.now(),
    k: "shape",
    shape: "polygon",
    pts,
    m,
    fill: { color },
    opacity,
    aa: true,
    bbox: polygonBBox(polygonPoints({ pts, m })),
  };
}
