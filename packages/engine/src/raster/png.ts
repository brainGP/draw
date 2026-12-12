/**
 * Minimal, deterministic PNG codec for document blobs (doc §5: patches are lossless PNG).
 *
 * Why not `createImageBitmap`/Canvas2D: browsers premultiply (and may color-convert) decoded
 * images, which loses precision on low-alpha pixels and differs between engines. Patches are the
 * rendered truth of `fill`/`text`/`raster` ops, so every client must get identical straight RGBA
 * bytes. Inflate/deflate use the platform's CompressionStream (zlib format = PNG's IDAT), so no
 * dependency is needed. Works on the main thread, in workers and in Node (tests).
 *
 * Decoder: non-interlaced, bit depth 8 or 16, color types 0 (gray), 2 (RGB), 3 (palette, 8-bit),
 * 4 (gray+alpha), 6 (RGBA); tRNS honoured. Output is always straight (non-premultiplied) RGBA8.
 * Encoder: RGBA8, adaptive per-row filter (minimum sum of absolute differences).
 */

export class PngError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PngError";
  }
}

export type DecodedImage = { w: number; h: number; rgba: Uint8Array };

/** Largest image the decoder accepts (canvas limit, doc §9). */
export const PNG_MAX_SIDE = 8192;
export const PNG_MAX_PIXELS = 50_000_000;

const SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

let crcTable: Uint32Array | null = null;
export function crc32(data: Uint8Array, start = 0, end = data.length, seed = 0): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let c = ~seed >>> 0;
  for (let i = start; i < end; i++) c = crcTable[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

async function pipe(
  data: Uint8Array,
  stream: CompressionStream | DecompressionStream,
  maxOut = Infinity,
): Promise<Uint8Array> {
  const writer = stream.writable.getWriter();
  const written = writer.write(data as Uint8Array<ArrayBuffer>).then(() => writer.close());
  written.catch(() => {}); // surfaced through the reader
  const reader = stream.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxOut) {
        await reader.cancel();
        throw new PngError("image data is larger than its header says");
      }
      chunks.push(value);
    }
  } catch (err) {
    if (err instanceof PngError) throw err;
    throw new PngError("corrupt compressed image data");
  }
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.byteLength;
  }
  return out;
}

const paeth = (a: number, b: number, c: number) => {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
};

const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

/** Decodes a PNG into straight RGBA8. Throws PngError for anything unsupported or corrupt. */
export async function decodePng(bytes: Uint8Array): Promise<DecodedImage> {
  if (bytes.length < 33 || !SIG.every((v, i) => bytes[i] === v)) throw new PngError("not a PNG");
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 8;
  let w = 0;
  let h = 0;
  let depth = 0;
  let colorType = -1;
  let palette: Uint8Array | null = null;
  let trns: Uint8Array | null = null;
  const idat: Uint8Array[] = [];
  let idatLen = 0;
  let sawEnd = false;
  let first = true;
  while (pos + 12 <= bytes.length) {
    const len = dv.getUint32(pos);
    const type = String.fromCharCode(...bytes.subarray(pos + 4, pos + 8));
    const dataStart = pos + 8;
    const dataEnd = dataStart + len;
    if (len > 0x7fffffff || dataEnd + 4 > bytes.length) throw new PngError("truncated PNG");
    if (crc32(bytes, pos + 4, dataEnd) !== dv.getUint32(dataEnd))
      throw new PngError(`bad CRC in ${type}`);
    const data = bytes.subarray(dataStart, dataEnd);
    if (first && type !== "IHDR") throw new PngError("PNG must start with IHDR");
    first = false;
    if (type === "IHDR") {
      if (len !== 13) throw new PngError("bad IHDR");
      w = dv.getUint32(dataStart);
      h = dv.getUint32(dataStart + 4);
      depth = data[8];
      colorType = data[9];
      if (data[10] !== 0 || data[11] !== 0) throw new PngError("unsupported PNG compression");
      if (data[12] !== 0) throw new PngError("interlaced PNGs are not supported");
    } else if (type === "PLTE") {
      palette = data;
    } else if (type === "tRNS") {
      trns = data;
    } else if (type === "IDAT") {
      idat.push(data);
      idatLen += len;
    } else if (type === "IEND") {
      sawEnd = true;
      break;
    } else if ((type.charCodeAt(0) & 0x20) === 0) {
      // Unknown critical chunk (uppercase first letter); ancillary chunks are skipped.
      throw new PngError(`unsupported critical chunk ${type}`);
    }
    pos = dataEnd + 4;
  }
  if (!sawEnd) throw new PngError("truncated PNG (no IEND)");
  if (w < 1 || h < 1 || w > PNG_MAX_SIDE || h > PNG_MAX_SIDE || w * h > PNG_MAX_PIXELS)
    throw new PngError("image dimensions out of range");
  const ch = CHANNELS[colorType];
  if (!ch) throw new PngError(`unsupported color type ${colorType}`);
  if (!(depth === 8 || (depth === 16 && colorType !== 3)))
    throw new PngError(`unsupported bit depth ${depth}`);
  if (colorType === 3 && !palette) throw new PngError("palette PNG without PLTE");

  const bpp = (ch * depth) / 8; // bytes per pixel (≥ 1 for supported depths)
  const stride = w * bpp;
  const expected = h * (stride + 1);
  const z = new Uint8Array(idatLen);
  let o = 0;
  for (const c of idat) {
    z.set(c, o);
    o += c.length;
  }
  const raw = await pipe(z, new DecompressionStream("deflate"), expected);
  if (raw.length !== expected) throw new PngError("image data is shorter than its header says");

  // Unfilter in place, row by row.
  const cur = new Uint8Array(stride);
  const prev = new Uint8Array(stride);
  const rgba = new Uint8Array(w * h * 4);
  const tr = trns && colorType !== 3 && trns.length >= (colorType === 0 ? 2 : 6) ? trns : null;
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)];
    const row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0;
      const b = prev[i];
      const c = i >= bpp ? prev[i - bpp] : 0;
      let v = row[i];
      if (f === 1) v += a;
      else if (f === 2) v += b;
      else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) v += paeth(a, b, c);
      else if (f !== 0) throw new PngError(`bad filter type ${f}`);
      cur[i] = v & 0xff;
    }
    // Convert the row to RGBA8.
    const s = depth === 16 ? 2 : 1; // take the high byte of 16-bit samples
    for (let x = 0; x < w; x++) {
      const p = x * bpp;
      const q = (y * w + x) * 4;
      const sample = (k: number) => cur[p + k * s];
      let r: number, g: number, b2: number, al: number;
      if (colorType === 6) [r, g, b2, al] = [sample(0), sample(1), sample(2), sample(3)];
      else if (colorType === 2) {
        [r, g, b2, al] = [sample(0), sample(1), sample(2), 255];
        if (tr) {
          const eq =
            depth === 16
              ? cur[p] === tr[0] &&
                cur[p + 1] === tr[1] &&
                cur[p + 2] === tr[2] &&
                cur[p + 3] === tr[3] &&
                cur[p + 4] === tr[4] &&
                cur[p + 5] === tr[5]
              : r === tr[1] && g === tr[3] && b2 === tr[5];
          if (eq) al = 0;
        }
      } else if (colorType === 4) [r, g, b2, al] = [sample(0), sample(0), sample(0), sample(1)];
      else if (colorType === 0) {
        r = g = b2 = sample(0);
        al = 255;
        if (tr && (depth === 16 ? cur[p] === tr[0] && cur[p + 1] === tr[1] : r === tr[1])) al = 0;
      } else {
        const idx = cur[p];
        if (idx * 3 + 2 >= palette!.length) throw new PngError("palette index out of range");
        r = palette![idx * 3];
        g = palette![idx * 3 + 1];
        b2 = palette![idx * 3 + 2];
        al = trns && idx < trns.length ? trns[idx] : 255;
      }
      rgba[q] = r;
      rgba[q + 1] = g;
      rgba[q + 2] = b2;
      rgba[q + 3] = al;
    }
    prev.set(cur);
  }
  return { w, h, rgba };
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out, 4, 8 + data.length));
  return out;
}

/** Encodes straight RGBA8 as a PNG (color type 6). Deterministic for a given platform zlib. */
export async function encodePng(rgba: Uint8Array, w: number, h: number): Promise<Uint8Array> {
  if (w < 1 || h < 1 || w > PNG_MAX_SIDE || h > PNG_MAX_SIDE || w * h > PNG_MAX_PIXELS)
    throw new PngError("image dimensions out of range");
  if (rgba.length !== w * h * 4) throw new PngError("pixel buffer size does not match w × h");
  const stride = w * 4;
  const raw = new Uint8Array(h * (stride + 1));
  const cand = [0, 1, 2, 3, 4].map(() => new Uint8Array(stride));
  for (let y = 0; y < h; y++) {
    const row = rgba.subarray(y * stride, (y + 1) * stride);
    const up = y > 0 ? rgba.subarray((y - 1) * stride, y * stride) : null;
    let best = 0;
    let bestSum = Infinity;
    for (let f = 0; f < 5; f++) {
      const c = cand[f];
      let sum = 0;
      for (let i = 0; i < stride; i++) {
        const a = i >= 4 ? row[i - 4] : 0;
        const b = up ? up[i] : 0;
        const cc = i >= 4 && up ? up[i - 4] : 0;
        const pred =
          f === 0 ? 0 : f === 1 ? a : f === 2 ? b : f === 3 ? (a + b) >> 1 : paeth(a, b, cc);
        const v = (row[i] - pred) & 0xff;
        c[i] = v;
        sum += v < 128 ? v : 256 - v;
      }
      if (sum < bestSum) {
        bestSum = sum;
        best = f;
      }
    }
    raw[y * (stride + 1)] = best;
    raw.set(cand[best], y * (stride + 1) + 1);
  }
  const ihdr = new Uint8Array(13);
  const hv = new DataView(ihdr.buffer);
  hv.setUint32(0, w);
  hv.setUint32(4, h);
  ihdr.set([8, 6, 0, 0, 0], 8);
  const z = await pipe(raw, new CompressionStream("deflate"));
  const parts = [
    new Uint8Array(SIG),
    chunk("IHDR", ihdr),
    chunk("IDAT", z),
    chunk("IEND", new Uint8Array()),
  ];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
