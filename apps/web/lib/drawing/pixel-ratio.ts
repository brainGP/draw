/**
 * Device pixels per CSS px for the drawing canvas and its overlays.
 *
 * Phones and other touch-first devices report 2.5–3×. Rendering a full-screen canvas at 3×
 * is 2.25× the pixels of 2× on the weakest GPUs, every frame, which is what made drawing
 * together stutter there (a friend's every stroke redraws the screen). On touch devices the
 * canvas renders at 2× at most; the difference is hard to see at arm's length. Mouse-driven
 * computers keep their full resolution.
 */
export const TOUCH_MAX_DPR = 2;

export function renderMaxDpr(win: Window | undefined = globalThis.window): number {
  if (!win) return Infinity;
  return isTouchFirst(win) ? TOUCH_MAX_DPR : Infinity;
}

/** The pixel ratio overlays should use: the screen's, capped like the canvas. */
export function renderDpr(win: Window | undefined = globalThis.window): number {
  if (!win) return 1;
  return Math.min(win.devicePixelRatio || 1, renderMaxDpr(win));
}

/**
 * The live overlay (friends' strokes in progress, drawn again every frame while they draw)
 * on touch devices: 1.5× is plenty for a preview that fades into the real stroke, and it
 * redraws at most ~30 times a second. Computers keep full resolution and frame rate.
 */
export const TOUCH_OVERLAY_DPR = 1.5;
export const TOUCH_OVERLAY_FRAME_MS = 30;

export function isTouchFirst(win: Window | undefined = globalThis.window): boolean {
  return win?.matchMedia?.("(pointer: coarse)").matches ?? false;
}

export function overlayDpr(win: Window | undefined = globalThis.window): number {
  const d = renderDpr(win);
  return isTouchFirst(win) ? Math.min(d, TOUCH_OVERLAY_DPR) : d;
}
