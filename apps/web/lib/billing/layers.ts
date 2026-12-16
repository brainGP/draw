import "server-only";
import type { ClientSession, Types } from "mongoose";
import { ApiError } from "@/lib/api/errors";
import { gateOwner } from "./gate";
import { FREE_LIMITS, PRO_LIMITS } from "./plans";

/**
 * Layers per canvas (stage C2). The limit is the canvas owner's, whoever draws. Downgrades
 * never remove layers: a canvas above its owner's limit keeps them all, and every change that
 * doesn't add a layer is still saved; only a change that adds layers past the limit is
 * refused.
 */

/** Every plan allows at least this many layers, so reaching it needs no plan decision. */
export const LAYER_FLOOR = Math.min(FREE_LIMITS.layers, PRO_LIMITS.layers);

export function layerLimitError(limit: number, layers: number) {
  return new ApiError(
    403,
    "LAYER_LIMIT",
    `A canvas can have at most ${limit} layers on its owner's plan. Delete a layer to add another.`,
    { limit, layers },
  );
}

/**
 * The owner's layer limit at the decision moment, taking the owner gate (so it can't race a
 * plan change, see lib/billing/gate.ts). Inside a transaction only. A missing owner gets the
 * smallest limit (fails closed).
 */
export async function ownerLayerLimit(
  ownerId: Types.ObjectId,
  session: ClientSession,
): Promise<number> {
  const decision = await gateOwner(ownerId, session);
  return decision?.limits.layers ?? LAYER_FLOOR;
}

/**
 * Refuses `layers` above the owner's limit. At or below the floor no plan is consulted;
 * above it the gate is taken in `session`.
 */
export async function assertLayersAllowed(
  ownerId: Types.ObjectId,
  layers: number,
  session: ClientSession,
): Promise<void> {
  if (layers <= LAYER_FLOOR) return;
  const limit = await ownerLayerLimit(ownerId, session);
  if (layers > limit) throw layerLimitError(limit, layers);
}
