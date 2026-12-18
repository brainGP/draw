/**
 * Turning a picture file into pieces the document can hold (client only).
 *
 * Only blobs of at most 16 KiB travel inside the document (and so reach the server and
 * everyone in a room), so a picture is cut into tiles, each encoded small enough. The whole
 * picture must also fit one change the server accepts (rooms: 1 MB), so it is shrunk until
 * its pieces add up to {@link IMPORT_BUDGET_BYTES}.
 *
 * Pieces are lossy WebP (photos stay small); browsers that can't encode WebP get PNG at a
 * lower resolution. A transparent one-pixel ring goes around the picture so its edges stay
 * smooth when it is turned.
 */

import { readbackNoise } from "./browser-quirks";

export const IMAGE_MAX_FILE_BYTES = 20 * 1024 * 1024;
export const IMAGE_MAX_SIDE = 2048;
export const PIECE_MAX_BYTES = 16 * 1024;
/** What the pieces of one picture may add up to (one change, with room for the op records). */
export const IMPORT_BUDGET_BYTES = 800_000;
export const PIECE_SIDE = 128;
const MIN_PIECE_SIDE = 16;
const RING = 1;

export type ImagePiece = { at: [number, number]; bytes: Uint8Array };
export type PreparedImage = {
  /** Picture size in px, the transparent ring included. */
  w: number;
  h: number;
  pieces: ImagePiece[];
  mime: "image/webp" | "image/png";
  /** Bytes of all pieces together. */
  bytes: number;
  /** Shrunk from the file's own size (to the side limit or to fit the budget). */
  scaled: boolean;
  name: string;
};

export class ImageImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ImageImportError";
  }
}

/** The size to draw a w×h picture at so its long side is at most `max` (never enlarged). */
export function fitSide(w: number, h: number, max: number): { w: number; h: number } {
  const k = Math.min(1, max / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}

/** How much to shrink by when `bytes` came out over `budget` (area scales with bytes). */
export function shrinkFactor(bytes: number, budget: number): number {
  return Math.max(0.25, Math.min(0.95, Math.sqrt(budget / bytes) * 0.92));
}

/**
 * Where the picture goes on a W×H canvas: as large as it is, but no more than 80% of the
 * canvas either way, centred. Picture px → canvas px.
 */
export function placement(
  pw: number,
  ph: number,
  W: number,
  H: number,
): [number, number, number, number, number, number] {
  const k = Math.min(1, (0.8 * W) / pw, (0.8 * H) / ph);
  const e = (W - pw * k) / 2;
  const f = (H - ph * k) / 2;
  // A picture kept at its own size lands on whole pixels: drawn exactly, no resampling.
  return k === 1 ? [1, 0, 0, 1, Math.round(e), Math.round(f)] : [k, 0, 0, k, e, f];
}

/** A display name for the layer: the file name without its extension. */
export function layerNameFor(fileName: string): string {
  const base = fileName.replace(/\.[a-z0-9]{2,5}$/i, "").trim();
  return (base || "Image").slice(0, 64);
}

type Canvas2D = {
  canvas: OffscreenCanvas | HTMLCanvasElement;
  ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;
};

function makeCanvas(w: number, h: number): Canvas2D {
  if (typeof OffscreenCanvas !== "undefined") {
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext("2d");
    if (ctx) return { canvas, ctx };
  }
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new ImageImportError("This browser can't prepare images.");
  return { canvas, ctx };
}

async function toBlob(c: Canvas2D["canvas"], type: string, quality?: number): Promise<Blob> {
  if ("convertToBlob" in c) return c.convertToBlob({ type, quality });
  const blob = await new Promise<Blob | null>((r) => c.toBlob(r, type, quality));
  if (!blob) throw new ImageImportError("This browser couldn't encode the image.");
  return blob;
}

let webpSupport: Promise<boolean> | null = null;
/** Can this browser encode WebP? (Safari can't: it hands back PNG.) */
function canEncodeWebp(): Promise<boolean> {
  webpSupport ??= (async () => {
    try {
      const { canvas } = makeCanvas(2, 2);
      return (await toBlob(canvas, "image/webp", 0.8)).type === "image/webp";
    } catch {
      return false;
    }
  })();
  return webpSupport;
}

/**
 * True when every pixel in the area is fully transparent. `noise`: alpha read back this low
 * still counts as transparent (Brave adds a little noise to read-back pixels).
 */
export function blank(
  px: Uint8ClampedArray,
  w: number,
  x: number,
  y: number,
  pw: number,
  ph: number,
  noise = 0,
) {
  for (let j = y; j < y + ph; j++)
    for (let i = x; i < x + pw; i++) if (px[(j * w + i) * 4 + 3] > noise) return false;
  return true;
}

/** Pixels read back from a 2D canvas, or a clear error when the browser refused to give them. */
function readPixels(ctx: Canvas2D["ctx"], w: number, h: number) {
  const data = ctx.getImageData(0, 0, w, h).data;
  if (data.length !== w * h * 4)
    throw new ImageImportError(
      "This browser blocked reading the picture's pixels. If you use Brave, allow it for this site in Shields and try again.",
    );
  return data;
}

async function encodePieces(
  full: Canvas2D,
  w: number,
  h: number,
  mime: PreparedImage["mime"],
  quality: number,
  budget: number,
): Promise<{ pieces: ImagePiece[] | null; bytes: number }> {
  const px = readPixels(full.ctx, w, h);
  const noise = readbackNoise();
  const pieces: ImagePiece[] = [];
  let total = 0;
  const piece = makeCanvas(PIECE_SIDE, PIECE_SIDE);
  const visit = async (x: number, y: number, pw: number, ph: number): Promise<boolean> => {
    if (blank(px, w, x, y, pw, ph, noise)) return true;
    if (piece.canvas.width !== pw || piece.canvas.height !== ph) {
      piece.canvas.width = pw;
      piece.canvas.height = ph;
    }
    piece.ctx.clearRect(0, 0, pw, ph);
    piece.ctx.drawImage(full.canvas as CanvasImageSource, x, y, pw, ph, 0, 0, pw, ph);
    const blob = await toBlob(piece.canvas, mime, mime === "image/webp" ? quality : undefined);
    if (blob.type !== mime) throw new ImageImportError("This browser couldn't encode the image.");
    if (blob.size > PIECE_MAX_BYTES && Math.max(pw, ph) > MIN_PIECE_SIDE) {
      // Too detailed for one piece: split the longer side.
      if (pw >= ph) {
        const half = Math.ceil(pw / 2);
        return (await visit(x, y, half, ph)) && visit(x + half, y, pw - half, ph);
      }
      const half = Math.ceil(ph / 2);
      return (await visit(x, y, pw, half)) && visit(x, y + half, pw, ph - half);
    }
    if (blob.size > PIECE_MAX_BYTES) return false;
    total += blob.size;
    // Over budget: keep counting (to know how much to shrink by), stop keeping pieces.
    if (total <= budget)
      pieces.push({ at: [x, y], bytes: new Uint8Array(await blob.arrayBuffer()) });
    return true;
  };
  for (let y = 0; y < h; y += PIECE_SIDE) {
    for (let x = 0; x < w; x += PIECE_SIDE) {
      const ok = await visit(x, y, Math.min(PIECE_SIDE, w - x), Math.min(PIECE_SIDE, h - y));
      if (!ok) return { pieces: null, bytes: Infinity };
    }
  }
  return { pieces: total <= budget ? pieces : null, bytes: total };
}

/**
 * Reads a picture file and cuts it into document-sized pieces. Throws ImageImportError with
 * a message for people when the file can't be used.
 */
export async function prepareImage(
  file: Blob & { name?: string },
  opts: { budget?: number; maxSide?: number } = {},
): Promise<PreparedImage> {
  if (file.size > IMAGE_MAX_FILE_BYTES)
    throw new ImageImportError("That image is over 20 MB. Try a smaller one.");
  if (file.type && !file.type.startsWith("image/"))
    throw new ImageImportError("That file isn't an image. Use PNG, JPEG, WebP or GIF.");
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new ImageImportError("Couldn't read that image. Use PNG, JPEG, WebP or GIF.");
  }
  try {
    const budget = opts.budget ?? IMPORT_BUDGET_BYTES;
    const mime = (await canEncodeWebp()) ? "image/webp" : "image/png";
    let size = fitSide(bitmap.width, bitmap.height, opts.maxSide ?? IMAGE_MAX_SIDE);
    let scaled = size.w !== bitmap.width || size.h !== bitmap.height;
    for (let attempt = 0; attempt < 8; attempt++) {
      const w = size.w + RING * 2;
      const h = size.h + RING * 2;
      const full = makeCanvas(w, h);
      full.ctx.imageSmoothingQuality = "high";
      full.ctx.drawImage(bitmap, RING, RING, size.w, size.h);
      const quality = attempt < 2 ? 0.85 : 0.75;
      const res = await encodePieces(full, w, h, mime, quality, budget);
      if (res.pieces) {
        if (!res.pieces.length) throw new ImageImportError("That image is empty.");
        return {
          w,
          h,
          pieces: res.pieces,
          mime,
          bytes: res.bytes,
          scaled,
          name: layerNameFor(file.name ?? ""),
        };
      }
      // Over budget: shrink and try again.
      const k = Number.isFinite(res.bytes) ? shrinkFactor(res.bytes, budget) : 0.7;
      size = { w: Math.max(8, Math.round(size.w * k)), h: Math.max(8, Math.round(size.h * k)) };
      scaled = true;
    }
    throw new ImageImportError("That image is too detailed to add. Try a smaller one.");
  } finally {
    bitmap.close();
  }
}

/** Decodes a blob with the browser (WebP pieces of imported pictures) to straight RGBA. */
export async function decodeImageInBrowser(
  bytes: Uint8Array,
  mime: string,
): Promise<{ w: number; h: number; rgba: Uint8Array }> {
  const bitmap = await createImageBitmap(new Blob([bytes as BlobPart], { type: mime }), {
    premultiplyAlpha: "none",
    colorSpaceConversion: "none",
  });
  try {
    const { ctx } = makeCanvas(bitmap.width, bitmap.height);
    ctx.drawImage(bitmap, 0, 0);
    const data = readPixels(ctx, bitmap.width, bitmap.height);
    return { w: bitmap.width, h: bitmap.height, rgba: new Uint8Array(data.buffer) };
  } finally {
    bitmap.close();
  }
}
