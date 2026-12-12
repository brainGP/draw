import { classifyOp } from "../doc/schema";
import type { BlobRef, KnownOp, OpRecord } from "../doc/types";

/**
 * What the renderer can draw for each op record (Engine §4.6, doc §4.3 determinism policy).
 *
 * M2 renders blob-backed patch placement (`fill`: an RGBA patch at an integer offset). Other
 * known kinds are **pending** until their renderers land: `stroke` (dab shader, M3), and
 * `shape`, `text`, `raster` and `clip` masks (Phase 5, with their tools). Pending, unknown
 * (newer client) and invalid records draw nothing and are counted, never altered (doc §7).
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

export type LayerPlan = {
  sources: PatchSource[];
  /** Known ops whose renderer isn't implemented yet, by kind. */
  pending: Record<string, number>;
  unknown: number;
  invalid: number;
  /** Ops referencing a blob with no BlobRef in the document. */
  missingRef: number;
};

export const PENDING_REASON: Record<string, string> = {
  stroke: "M3",
  shape: "Phase 5",
  text: "Phase 5",
  raster: "Phase 5",
  clip: "Phase 5",
};

export function planLayer(
  ops: readonly OpRecord[],
  blobRef: (hash: string) => BlobRef | undefined,
): LayerPlan {
  const plan: LayerPlan = { sources: [], pending: {}, unknown: 0, invalid: 0, missingRef: 0 };
  const pend = (k: string) => (plan.pending[k] = (plan.pending[k] ?? 0) + 1);
  for (const rec of ops) {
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
