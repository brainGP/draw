import type { BrushParams } from "@drawtogether/engine";

/**
 * Predicted ink: a short, temporary line from the end of the stroke drawn so far to where the
 * pen is now, and one frame beyond (the browser's getPredictedEvents, or the engine's own
 * velocity estimate). It hides most of the gap between the pen and the ink on tablets.
 *
 * It is never stored, sent or put in a layer: it lives on its own 2D canvas over the artwork,
 * is redrawn every frame from scratch and cleared at pen-up, cancel and pinch. The ink that
 * stays is still drawn only from real pointer samples.
 *
 * Shown only where a plain line is a fair preview of the brush: not for erasers or two-colour
 * blend brushes (the line would show the wrong colour), not with strong line smoothing (the
 * ink deliberately trails the pen there, and a line to the pen would promise ink that never
 * comes). Users can switch it off: localStorage "canvastogether.predictInk" = "off".
 */

export const PREDICT_INK_KEY = "canvastogether.predictInk";

/** Strongest stabilizer (0–1, see StrokeFilter) the tail is still shown with. */
export const TAIL_MAX_STABILIZATION = 0.2;

export function predictInkEnabled(storage: Pick<Storage, "getItem"> | null): boolean {
  try {
    return storage?.getItem(PREDICT_INK_KEY) !== "off";
  } catch {
    return true; // storage blocked (private mode, Brave shields): keep the default
  }
}

/** Whether a stroke with this brush (and the user's line smoothing 0–1) gets a tail. */
export function tailAllowed(b: BrushParams, stabilize: number): boolean {
  if (b.eraser || b.dynamics.blend) return false;
  // The same strength the brush tool's filter uses (BrushTool.begin).
  const k = Math.min(1, Math.max(0, stabilize));
  return Math.max(b.stabilization, k * 0.3) <= TAIL_MAX_STABILIZATION;
}

/** CSS colour of the tail: the stroke colour, a little lighter for soft or see-through brushes. */
export function tailStyle(color: number, b: Pick<BrushParams, "opacity" | "hardness">): string {
  const a = Math.max(0.15, Math.min(1, b.opacity * (b.hardness < 0.5 ? 0.55 : 0.9)));
  return `rgba(${(color >> 16) & 255}, ${(color >> 8) & 255}, ${color & 255}, ${a.toFixed(3)})`;
}

export type TailPoint = { x: number; y: number };

/**
 * Draws the tail in view (CSS) px: from the last dab (`from`, with its width in view px)
 * through the real pen position to the predicted one. Draws nothing when all three points sit
 * within half a pixel (nothing to hide). Returns whether anything was drawn.
 */
export function drawTail(
  ctx: Pick<
    CanvasRenderingContext2D,
    | "beginPath"
    | "moveTo"
    | "lineTo"
    | "stroke"
    | "setTransform"
    | "lineWidth"
    | "lineCap"
    | "lineJoin"
    | "strokeStyle"
  >,
  dpr: number,
  from: TailPoint,
  width: number,
  raw: TailPoint,
  ahead: TailPoint,
  style: string,
): boolean {
  const far = Math.max(
    Math.hypot(raw.x - from.x, raw.y - from.y),
    Math.hypot(ahead.x - from.x, ahead.y - from.y),
  );
  if (!(far >= 0.5) || !(width > 0)) return false;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.lineWidth = Math.max(1, width);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = style;
  ctx.beginPath();
  ctx.moveTo(from.x, from.y);
  ctx.lineTo(raw.x, raw.y);
  ctx.lineTo(ahead.x, ahead.y);
  ctx.stroke();
  return true;
}
