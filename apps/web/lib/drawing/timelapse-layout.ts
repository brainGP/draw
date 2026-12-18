/**
 * Where things go in a timelapse frame: its size, the canvas, the caption under it and the
 * name tag that follows the pen. Pure (no DOM, no engine), so it is unit-tested in Node.
 */

/**
 * The video's shape. "fit": full HD in the canvas's own shape (square canvases get a square
 * video). "vertical": 1080×1920 for Reels, TikTok and Shorts, whatever the canvas's shape.
 */
export type TimelapseFormat = "fit" | "vertical";

/** Frame size for a canvas of `canvasW`×`canvasH` in `format`. */
export function frameSize(
  canvasW: number,
  canvasH: number,
  format: TimelapseFormat = "fit",
): { width: number; height: number } {
  if (format === "vertical") return { width: 1080, height: 1920 };
  const a = canvasW / canvasH;
  if (a >= 1.15) return { width: 1920, height: 1080 };
  if (a <= 1 / 1.15) return { width: 1080, height: 1920 };
  return { width: 1080, height: 1080 };
}

/** Whether a canvas's "fit" video is vertical already (then there's nothing to choose). */
export function fitsVertical(canvasW: number, canvasH: number): boolean {
  return frameSize(canvasW, canvasH).height > frameSize(canvasW, canvasH).width;
}

export type FrameLayout = {
  /** 1 at 1080 px on the frame's short side. */
  u: number;
  /** The canvas in the frame (px), and frame px per canvas px. */
  art: { x: number; y: number; w: number; h: number; scale: number };
  /** The bottom of the canvas, where the caption starts. */
  captionTop: number;
};

/** Where things go in a frame (px). Caption below the canvas; even sizes for the encoder. */
export function frameLayout(
  frame: { width: number; height: number },
  canvasW: number,
  canvasH: number,
): FrameLayout {
  const u = Math.min(frame.width, frame.height) / 1080;
  const margin = Math.round(56 * u);
  const caption = Math.round(150 * u);
  const boxW = frame.width - 2 * margin;
  // A tall frame keeps the canvas and its caption out of the bands where the social apps
  // draw their own text and buttons: an eighth of the height at the top, a sixth at the
  // bottom.
  const tall = frame.height / frame.width > 1.5;
  const top = tall ? Math.round(frame.height / 8) : margin;
  const bottom = tall ? Math.round(frame.height / 6) : 0;
  const boxH = frame.height - top - caption - bottom;
  const s = Math.min(boxW / canvasW, boxH / canvasH);
  const w = Math.max(2, Math.floor((canvasW * s) / 2) * 2);
  const h = Math.max(2, Math.floor((canvasH * s) / 2) * 2);
  const x = Math.round((frame.width - w) / 2);
  const y = Math.round(top + (boxH - h) / 2);
  return { u, art: { x, y, w, h, scale: w / canvasW }, captionTop: y + h };
}

/** Who's on screen at `frame`: the turn being drawn, or (in the hold) everyone. */
export function captionAt(
  plan: { turns: { by: string; fromFrame: number }[]; holdFrom: number },
  frame: number,
): { kind: "turn"; by: string; index: number } | { kind: "end" } {
  if (frame >= plan.holdFrom || plan.turns.length === 0) return { kind: "end" };
  let k = 0;
  for (let i = 0; i < plan.turns.length; i++) if (plan.turns[i].fromFrame <= frame) k = i;
  return { kind: "turn", by: plan.turns[k].by, index: k };
}

/** "Ada", "Ada and Bo", "Ada, Bo and Cy". */
export function namesList(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/** Frames a name tag stays where the pen lifted, so it doesn't flicker between strokes. */
export const TAG_LINGER_FRAMES = 12;

/**
 * The name tag next to the pen: a pill of `textW` px of text, just right of and below the
 * pen (as a cursor's label sits), moved inside the canvas when that would leave it. `pen` is
 * in canvas px. Returns the pen's point in the frame and the pill's box.
 */
export function tagBox(
  L: FrameLayout,
  pen: { x: number; y: number },
  textW: number,
): { px: number; py: number; x: number; y: number; w: number; h: number } {
  const { u, art } = L;
  const px = art.x + pen.x * art.scale;
  const py = art.y + pen.y * art.scale;
  const h = Math.round(44 * u);
  const w = Math.round(textW + 2 * 18 * u);
  const off = Math.round(14 * u);
  const pad = Math.round(8 * u);
  // Right of the pen, or left of it near the right edge; below it, or above near the bottom.
  let x = px + off;
  if (x + w > art.x + art.w - pad) x = px - off - w;
  let y = py + off;
  if (y + h > art.y + art.h - pad) y = py - off - h;
  x = Math.min(Math.max(x, art.x + pad), art.x + art.w - pad - w);
  y = Math.min(Math.max(y, art.y + pad), art.y + art.h - pad - h);
  return { px, py, x, y, w, h };
}

/** Black or white text, whichever reads better on `hex` ("#rrggbb"). */
export function inkOn(hex: string): "#101014" | "#ffffff" {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return "#101014";
  const n = parseInt(m[1], 16);
  const lin = (c: number) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const l = 0.2126 * lin(n >> 16) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
  // Contrast against black vs against white.
  return (l + 0.05) / 0.05 >= 1.05 / (l + 0.05) ? "#101014" : "#ffffff";
}
