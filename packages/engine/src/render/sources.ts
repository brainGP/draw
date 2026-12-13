import { brushSupported } from "../brush/dabs";
import type { BrushParams } from "../brush/params";
import { classifyOp } from "../doc/schema";
import type { BlobRef, KnownOp, OpRecord } from "../doc/types";
import { integerTranslation, placedSource, type PlacedSource } from "./placed";
import { polygonBBox, polygonPoints, type PolygonSource } from "./polygon";

/**
 * What the renderer can draw for each op record (Engine §4.6, doc §4.3 determinism policy).
 *
 * Rendered: `fill` patches (M2), placed `raster` patches (imported images, moved fills), `stroke` ops with a round-tip brush (M3; continuation ops
 * are joined into one stroke, as they were drawn), and filled `shape` polygons (the lasso fill). **Pending** until their renderers land:
 * strokes whose brush uses an eraser, texture tip, grain or velocity dynamics (M4/later), and
 * `shape`, `text`, `raster` and `clip` masks (Phase 5). Pending, unknown (newer client) and
 * invalid records draw nothing and are counted, never altered (doc §7).
 */
export type PatchSource = {
  kind: "patch";
  opId: string;
  hash: string;
  x: number;
  y: number;
  w: number;
  h: number;
};

export type StrokeSource = {
  kind: "stroke";
  /** First op id; the cache key for decoded samples and dabs. */
  opId: string;
  opIds: string[];
  samples: Uint8Array[];
  brush: BrushParams;
  brushHash: string;
  color: number;
  /** Blend brushes: the second colour (absent: same as color). */
  color2?: number;
  seed: number;
  /** Union of the ops' bboxes (canvas px). */
  x: number;
  y: number;
  w: number;
  h: number;
};

export type RenderSource = PatchSource | StrokeSource | PolygonSource | PlacedSource;

export type LayerPlan = {
  sources: RenderSource[];
  /** Ids of every op in the layer, in order (to recognise appended ops). */
  opIds: string[];
  /** Known ops whose renderer isn't implemented yet, by kind. */
  pending: Record<string, number>;
  unknown: number;
  invalid: number;
  /** Ops referencing a blob or brush that isn't in the document. */
  missingRef: number;
};

export const PENDING_REASON: Record<string, string> = {
  shape: "Phase 5",
  text: "Phase 5",
  raster: "Phase 5",
  clip: "Phase 5",
};

export function planLayer(
  ops: readonly OpRecord[],
  blobRef: (hash: string) => BlobRef | undefined,
  brushOf: (hash: string) => BrushParams | undefined = () => undefined,
): LayerPlan {
  const plan: LayerPlan = {
    sources: [],
    opIds: [],
    pending: {},
    unknown: 0,
    invalid: 0,
    missingRef: 0,
  };
  const pend = (k: string) => (plan.pending[k] = (plan.pending[k] ?? 0) + 1);
  for (const rec of ops) {
    plan.opIds.push(typeof rec.id === "string" ? rec.id : "");
    const { cls } = classifyOp(rec);
    if (cls === "unknown") {
      plan.unknown++;
      continue;
    }
    if (cls === "invalid") {
      plan.invalid++;
      continue;
    }
    const op = rec as KnownOp;
    if (op.clip) {
      pend("clip");
      continue;
    }
    if (op.k === "stroke") {
      const brush = brushOf(op.brush);
      if (!brush) {
        plan.missingRef++;
        continue;
      }
      const sup = brushSupported(brush);
      if (!sup.ok) {
        pend(sup.reason);
        continue;
      }
      const prev = plan.sources[plan.sources.length - 1];
      if (
        op.cont &&
        prev?.kind === "stroke" &&
        prev.opIds[prev.opIds.length - 1] === op.cont &&
        prev.brushHash === op.brush &&
        prev.color === op.color &&
        prev.color2 === op.color2 &&
        prev.seed === op.seed
      ) {
        prev.opIds.push(op.id);
        prev.samples.push(op.samples);
        const x1 = Math.max(prev.x + prev.w, op.bbox[0] + op.bbox[2]);
        const y1 = Math.max(prev.y + prev.h, op.bbox[1] + op.bbox[3]);
        prev.x = Math.min(prev.x, op.bbox[0]);
        prev.y = Math.min(prev.y, op.bbox[1]);
        prev.w = x1 - prev.x;
        prev.h = y1 - prev.y;
        continue;
      }
      plan.sources.push({
        kind: "stroke",
        opId: op.id,
        opIds: [op.id],
        samples: [op.samples],
        brush,
        brushHash: op.brush,
        color: op.color,
        ...(op.color2 !== undefined ? { color2: op.color2 } : {}),
        seed: op.seed,
        x: op.bbox[0],
        y: op.bbox[1],
        w: op.bbox[2],
        h: op.bbox[3],
      });
      continue;
    }
    // Filled polygons without an outline (the lasso fill). Other shapes, and outlines, are
    // drawn in Phase 5.
    if (op.k === "shape" && op.shape === "polygon" && op.fill && !op.stroke) {
      const pts = polygonPoints(op);
      const [x, y, w, h] = polygonBBox(pts);
      plan.sources.push({
        kind: "polygon",
        opId: op.id,
        pts,
        color: op.fill.color,
        opacity: op.opacity,
        aa: op.aa,
        x,
        y,
        w,
        h,
      });
      continue;
    }
    // Placed patches (imported images, moved fills). Erasing raster ops are still pending.
    if (op.k === "raster" && op.place && !op.erase) {
      const ref = blobRef(op.place.patch);
      if (!ref) {
        plan.missingRef++;
        continue;
      }
      const t = integerTranslation(op.place.m);
      if (t) {
        plan.sources.push({
          kind: "patch",
          opId: op.id,
          hash: op.place.patch,
          x: op.place.at[0] + t[0],
          y: op.place.at[1] + t[1],
          w: ref.w,
          h: ref.h,
        });
        continue;
      }
      const src = placedSource(op as typeof op & { place: NonNullable<typeof op.place> }, ref);
      if (src) plan.sources.push(src);
      else plan.invalid++;
      continue;
    }
    if (op.k !== "fill") {
      pend(op.k);
      continue;
    }
    const ref = blobRef(op.patch);
    if (!ref) {
      plan.missingRef++;
      continue;
    }
    plan.sources.push({
      kind: "patch",
      opId: op.id,
      hash: op.patch,
      x: op.at[0],
      y: op.at[1],
      w: ref.w,
      h: ref.h,
    });
  }
  return plan;
}
