/**
 * Full-resolution export: the artwork is rendered in pieces the size of the drawing
 * buffer (the screen canvas can't hold a 4096² image at once), each piece at the export
 * scale, and the pieces are stitched together. Pure math, so it can be tested without a GPU.
 */

/** Browsers refuse bigger 2D canvases (Safari's limit is 16,777,216 pixels; 32,767 px a side). */
export const MAX_EXPORT_PIXELS = 16_777_216;
export const MAX_EXPORT_SIDE = 16_384;

export type ExportTile = {
  /** Where the piece goes in the image (image px). */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Camera for the piece: canvas point (x / scale, y / scale) lands at the buffer's top left. */
  canvasX: number;
  canvasY: number;
};

/** The image size for a canvas at `scale`, shrunk if needed to fit the browser's limits. */
export function exportSize(
  width: number,
  height: number,
  scale: number,
): { width: number; height: number; scale: number; limited: boolean } {
  let s = scale;
  const fit = Math.min(
    1,
    MAX_EXPORT_SIDE / (width * s),
    MAX_EXPORT_SIDE / (height * s),
    Math.sqrt(MAX_EXPORT_PIXELS / (width * s * height * s)),
  );
  const limited = fit < 1;
  if (limited) s *= fit;
  const w = Math.max(1, Math.floor(width * s));
  const h = Math.max(1, Math.floor(height * s));
  return { width: w, height: h, scale: Math.min(w / width, h / height), limited };
}

/** Splits a `width`×`height` image into pieces no bigger than the drawing buffer. */
export function exportTilePlan(
  width: number,
  height: number,
  scale: number,
  bufferW: number,
  bufferH: number,
): ExportTile[] {
  if (bufferW < 1 || bufferH < 1) return [];
  const tiles: ExportTile[] = [];
  for (let y = 0; y < height; y += bufferH) {
    for (let x = 0; x < width; x += bufferW) {
      tiles.push({
        x,
        y,
        w: Math.min(bufferW, width - x),
        h: Math.min(bufferH, height - y),
        canvasX: x / scale,
        canvasY: y / scale,
      });
    }
  }
  return tiles;
}
