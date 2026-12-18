/**
 * Copy, cut and paste for the select tool: what was copied, where a paste lands and which
 * layers it goes on. Pure functions plus one in-memory clipboard per tab (no DOM, no engine),
 * so they're unit-tested.
 *
 * The copied things are kept as document ops (strokes, shapes, fills, picture pieces) with
 * the transform the selection had when it was copied, and the brushes their strokes use, so
 * a paste on another canvas in this tab draws the same lines. Fills and pictures refer to
 * image data stored with their own canvas: on another canvas they're left out (and said so).
 *
 * The system clipboard only carries a marker (`clipToken`): Ctrl/⌘+V then knows whether the
 * last thing copied anywhere was this selection or something else (a picture from another
 * app is added as an image layer, as before).
 */
import type * as Engine from "@drawtogether/engine";
import type { Rect } from "./selection";

export type ClipPart = {
  /** The layer it was copied from. */
  layerId: string;
  /** From an image layer (a picture): it goes back on one. */
  image: boolean;
  ops: Engine.KnownOp[];
};

export type Clip = {
  id: string;
  /** The canvas it was copied on. */
  canvasId: string;
  /** Bottom layer first. */
  parts: ClipPart[];
  /** Brush settings by hash, for every stroke in `parts`. */
  brushes: Record<string, Engine.BrushParams>;
  /** Its bounds on that canvas when copied (canvas px). */
  bounds: Rect;
  /** How many times it has been pasted (each paste lands a little further on). */
  pastes: number;
};

export const CLIP_PREFIX = "canvastogether-selection:";

/** The marker put on the system clipboard for a copy. */
export const clipToken = (clip: Pick<Clip, "id">) => `${CLIP_PREFIX}${clip.id}`;

/**
 * What a paste of the system clipboard should do: "ours" when it holds this tab's selection,
 * "other" when it holds something else (text, a picture, another tab's selection), "unknown"
 * when it can't be read (then the selection is pasted, if there is one).
 */
export function clipboardHolds(
  text: string | null | undefined,
  hasFiles: boolean,
  clip: Pick<Clip, "id"> | null,
): "ours" | "other" | "unknown" {
  if (hasFiles) return "other";
  if (text === null || text === undefined || text === "") return "unknown";
  return clip && text === clipToken(clip) ? "ours" : "other";
}

let current: Clip | null = null;
const listeners = new Set<() => void>();

/** This tab's clipboard (shared by every canvas opened in it). */
export const clipboard = {
  get: () => current,
  set(clip: Clip | null) {
    current = clip;
    for (const l of listeners) l();
  },
  subscribe(l: () => void) {
    listeners.add(l);
    return () => void listeners.delete(l);
  },
};

/**
 * How far a paste moves the copied things (canvas px). The nth paste (from 1) while the
 * original spot is on screen lands `step` px further down and right each time, so it's seen
 * as a copy; when the spot is off screen (scrolled away, or another canvas) the copy lands
 * in the middle of what's on screen.
 */
export function pasteOffset(
  bounds: Rect,
  visible: Rect,
  nth: number,
  step: number,
): { dx: number; dy: number } {
  const cx = bounds.x + bounds.w / 2;
  const cy = bounds.y + bounds.h / 2;
  const onScreen =
    cx >= visible.x &&
    cx <= visible.x + visible.w &&
    cy >= visible.y &&
    cy <= visible.y + visible.h;
  if (onScreen) {
    const d = Math.round(step * Math.max(1, nth));
    return { dx: d, dy: d };
  }
  return {
    dx: Math.round(visible.x + visible.w / 2 - cx),
    dy: Math.round(visible.y + visible.h / 2 - cy),
  };
}

/**
 * Which layer each part goes on (same order as `parts`), or a reason it can't be pasted.
 * - On the canvas it came from, each part goes back on its own layer when that layer can
 *   still take it, which keeps how things were stacked.
 * - Otherwise everything goes on the current layer: drawings on a drawing layer, and a
 *   picture only on an image layer.
 */
export function pasteTargets(
  clip: Pick<Clip, "parts" | "canvasId">,
  canvasId: string,
  layers: { id: string; image: boolean; editable: boolean }[],
  activeId: string | null,
): { targets: string[] } | { reason: string } {
  const byId = new Map(layers.map((l) => [l.id, l]));
  if (clip.canvasId === canvasId) {
    const own = clip.parts.map((p) => byId.get(p.layerId));
    if (own.every((l) => l?.editable)) return { targets: clip.parts.map((p) => p.layerId) };
  }
  const active = activeId ? byId.get(activeId) : undefined;
  if (!active?.editable) return { reason: "Pick a layer you can draw on, then paste." };
  const drawings = clip.parts.some((p) => !p.image);
  if (active.image && drawings) return { reason: "Pick a drawing layer to paste on." };
  if (!active.image && !drawings)
    return { reason: "Pictures go on their own layer: pick an image layer, or Add an image." };
  return { targets: clip.parts.map(() => active.id) };
}
