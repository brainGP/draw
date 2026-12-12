import "server-only";
import { createDocStore } from "@drawtogether/engine";

/**
 * A room canvas's first state, made on the server when the room starts: every participant
 * then loads the same canvas settings and first layer, instead of each device making its own
 * (two first layers that would both appear once synced).
 */
export function initialCanvasUpdate(opts: {
  width: number;
  height: number;
  backgroundColor: string;
  ownerId: string;
}): Uint8Array {
  const store = createDocStore();
  try {
    store.initialize(
      {
        width: opts.width,
        height: opts.height,
        background: { color: parseInt(opts.backgroundColor.slice(1), 16), transparent: false },
        createdAt: Date.now(),
      },
      { name: "Layer 1", createdBy: opts.ownerId },
    );
    return store.encodeDiff();
  } finally {
    store.destroy();
  }
}
