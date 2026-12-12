import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { sniffBlob } from "../src/doc/blobs";
import { crc32, decodePng, encodePng, PngError } from "../src/raster/png";
import { patternImage } from "../src/dev/generate";

/** Builds a PNG by hand (Node's zlib), so the decoder is tested against an independent encoder. */
function rawPng(
  w: number,
  h: number,
  colorType: number,
  depth: number,
  rows: number[][], // filter byte first, then the row's bytes
  extra: [string, number[]][] = [],
  opts: { interlace?: number } = {},
) {
  const chunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, data.length);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    out.set(data, 8);
    dv.setUint32(8 + data.length, crc32(out, 4, 8 + data.length));
    return out;
  };
  const ihdr = new Uint8Array(13);
  new DataView(ihdr.buffer).setUint32(0, w);
  new DataView(ihdr.buffer).setUint32(4, h);
  ihdr.set([depth, colorType, 0, 0, opts.interlace ?? 0], 8);
  const raw = new Uint8Array(rows.flat());
  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    ...extra.map(([t, d]) => chunk(t, new Uint8Array(d))),
    chunk("IDAT", new Uint8Array(deflateSync(raw))),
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

describe("PNG codec", () => {
  it("round-trips straight RGBA exactly, including transparent and partial alpha", async () => {
    const img = patternImage(97, 61, 7);
    const png = await encodePng(img.rgba, img.w, img.h);
    expect(sniffBlob(png)).toEqual({ mime: "image/png", w: 97, h: 61 });
    const back = await decodePng(png);
    expect(back.w).toBe(97);
    expect(back.h).toBe(61);
    expect(Buffer.from(back.rgba).equals(Buffer.from(img.rgba))).toBe(true);
    const alphas = new Set(Array.from(img.rgba.filter((_, i) => i % 4 === 3)));
    expect(alphas.has(0) && alphas.has(255) && alphas.size > 10).toBe(true);
  });

  it("decodes every filter type from an independent encoder", async () => {
    // 3×2 RGB rows; each row uses a different filter. Expected pixels computed by hand.
    const png = rawPng(2, 5, 2, 8, [
      [0, 10, 20, 30, 40, 50, 60], // None
      [1, 1, 2, 3, 4, 4, 4], // Sub: second px = first + (4,4,4)
      [2, 1, 1, 1, 1, 1, 1], // Up: previous row + 1
      [3, 0, 0, 0, 0, 0, 0], // Average
      [4, 0, 0, 0, 0, 0, 0], // Paeth
    ]);
    const { rgba } = await decodePng(png);
    const px = (x: number, y: number) =>
      Array.from(rgba.subarray((y * 2 + x) * 4, (y * 2 + x) * 4 + 4));
    expect(px(0, 0)).toEqual([10, 20, 30, 255]);
    expect(px(1, 0)).toEqual([40, 50, 60, 255]);
    expect(px(0, 1)).toEqual([1, 2, 3, 255]);
    expect(px(1, 1)).toEqual([5, 6, 7, 255]);
    expect(px(0, 2)).toEqual([2, 3, 4, 255]);
    expect(px(1, 2)).toEqual([6, 7, 8, 255]);
    // Average: x0 = floor((0 + up)/2) = (1,1,2); x1 = floor((left + up)/2) = ((1+6)>>1 ...)
    expect(px(0, 3)).toEqual([1, 1, 2, 255]);
    expect(px(1, 3)).toEqual([3, 4, 5, 255]);
    // Paeth with zero deltas copies the predictor; x0 predictor = up (left/upleft are 0).
    expect(px(0, 4)).toEqual([1, 1, 2, 255]);
  });

  it("decodes gray, gray+alpha, palette with tRNS and 16-bit", async () => {
    const gray = await decodePng(rawPng(2, 1, 0, 8, [[0, 0, 200]], [["tRNS", [0, 200]]]));
    expect(Array.from(gray.rgba)).toEqual([0, 0, 0, 255, 200, 200, 200, 0]);
    const ga = await decodePng(rawPng(1, 1, 4, 8, [[0, 90, 128]]));
    expect(Array.from(ga.rgba)).toEqual([90, 90, 90, 128]);
    const pal = await decodePng(
      rawPng(
        2,
        1,
        3,
        8,
        [[0, 1, 0]],
        [
          ["PLTE", [255, 0, 0, 0, 0, 255]],
          ["tRNS", [255, 64]],
        ],
      ),
    );
    expect(Array.from(pal.rgba)).toEqual([0, 0, 255, 64, 255, 0, 0, 255]);
    const deep = await decodePng(
      rawPng(1, 1, 6, 16, [[0, 0x12, 0x34, 0x56, 0x78, 0x9a, 0xbc, 0xff, 0xff]]),
    );
    expect(Array.from(deep.rgba)).toEqual([0x12, 0x56, 0x9a, 0xff]);
  });

  it("rejects corrupt, truncated, oversized-data and unsupported images", async () => {
    const good = await encodePng(new Uint8Array(16).fill(9), 2, 2);
    const flipped = good.slice();
    flipped[40] ^= 0xff; // inside IDAT: CRC mismatch
    await expect(decodePng(flipped)).rejects.toThrow(PngError);
    await expect(decodePng(good.slice(0, good.length - 8))).rejects.toThrow(/truncated/);
    await expect(decodePng(new Uint8Array(40))).rejects.toThrow(/not a PNG/);
    await expect(
      decodePng(rawPng(1, 1, 2, 8, [[0, 1, 2, 3]], [], { interlace: 1 })),
    ).rejects.toThrow(/interlaced/);
    await expect(
      decodePng(
        rawPng(1, 1, 2, 8, [
          [0, 1, 2, 3],
          [0, 1, 2, 3],
        ]),
      ),
    ).rejects.toThrow(/larger/);
    await expect(decodePng(rawPng(2, 1, 2, 8, [[0, 1, 2, 3]]))).rejects.toThrow(/shorter/);
    await expect(decodePng(rawPng(1, 1, 2, 8, [[7, 1, 2, 3]]))).rejects.toThrow(/filter/);
    await expect(decodePng(rawPng(1, 1, 0, 4, [[0, 0]]))).rejects.toThrow(/bit depth/);
    await expect(encodePng(new Uint8Array(4), 2, 2)).rejects.toThrow(/size/);
  });
});
