import * as Y from "yjs";
import type { BrushParams } from "../../src/brush/params";
import { newId } from "../../src/core/id";
import { prepareBrush, YDocStore, type PreparedBrush } from "../../src/doc/store";
import type { StrokeOp } from "../../src/doc/types";
import { encodeSamples } from "../../src/stroke/smp1";
import { trace } from "./traces";

/** A valid brush config for tests (not a product preset: presets are M4). */
export const TEST_BRUSH: BrushParams = {
  v: 1,
  tip: { shape: "round", roundness: 1, angle: 0 },
  size: 12,
  minSize: 0.2,
  hardness: 0.8,
  opacity: 1,
  flow: 0.9,
  spacing: 0.1,
  accumulate: "over",
  dynamics: {
    pressure: { size: true, opacity: false, flow: false, curve: [0.25, 0.25, 0.75, 0.75] },
    tilt: { size: 0, angle: false },
    rotation: "fixed",
    jitter: { size: 0, angle: 0, scatter: 0, opacity: 0 },
  },
  smoothing: 0.3,
  stabilization: 0,
  stabilizerMode: "lazy",
  eraser: false,
};

export const USER = "665f00000000000000000001";

export function newStore(doc?: Y.Doc) {
  const store = new YDocStore(doc ?? new Y.Doc());
  store.initialize(
    {
      width: 2048,
      height: 1536,
      background: { color: 0xffffff, transparent: false },
      createdAt: 1_797_000_000_000,
    },
    { name: "Layer 1", createdBy: USER },
  );
  return store;
}

export function strokeOp(
  brush: PreparedBrush,
  overrides: Partial<StrokeOp> = {},
  seed = 1,
): StrokeOp {
  return {
    v: 1,
    id: newId(),
    k: "stroke",
    by: USER,
    t: 1_797_000_000_000,
    bbox: [100, 100, 400, 300],
    brush: brush.hash,
    color: 0x1a2b3c,
    seed,
    samples: encodeSamples(trace(60, { pressure: true, seed }), { pressure: true }),
    ...overrides,
  };
}

export const brushP = () => prepareBrush(TEST_BRUSH);

/** Applies every update of `from` to `to` with the given origin (simulates sync or reload). */
export function sync(from: Y.Doc, to: Y.Doc, origin: unknown = "test-sync") {
  Y.applyUpdate(to, Y.encodeStateAsUpdate(from, Y.encodeStateVector(to)), origin);
}
