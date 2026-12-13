import { describe, expect, it } from "vitest";
import { BlobError, MemoryBlobStore, prepareBlob, sniffBlob } from "../src/doc/blobs";
import { DEFAULT_LAYER_ID } from "../src/doc/store";
import { newStore } from "./fixtures/doc";

/** A minimal PNG signature + IHDR header (only the header is inspected). */
function png(w: number, h: number, extra = 0) {
  const b = new Uint8Array(33 + extra);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const dv = new DataView(b.buffer);
  dv.setUint32(16, w);
  dv.setUint32(20, h);
  return b;
}

function webp(chunk: "VP8L" | "VP8 ", w: number, h: number) {
  const b = new Uint8Array(30);
  b.set(
    [..."RIFF"].map((c) => c.charCodeAt(0)),
    0,
  );
  b.set(
    [..."WEBP"].map((c) => c.charCodeAt(0)),
    8,
  );
  b.set(
    [...chunk].map((c) => c.charCodeAt(0)),
    12,
  );
  b[20] = 0x2f;
  const bits = (w - 1) | ((h - 1) << 14);
  new DataView(b.buffer).setUint32(21, bits, true);
  return b;
}

/** A lossy WebP header: "VP8 " key frame, or "VP8X" (extended, with alpha). */
function lossyWebp(chunk: "VP8 " | "VP8X", w: number, h: number, keyFrame = true) {
  const b = new Uint8Array(32);
  const put = (s: string, o: number) =>
    b.set(
      [...s].map((c) => c.charCodeAt(0)),
      o,
    );
  put("RIFF", 0);
  put("WEBP", 8);
  put(chunk, 12);
  if (chunk === "VP8X") {
    b.set([(w - 1) & 255, ((w - 1) >> 8) & 255, (w - 1) >> 16], 24);
    b.set([(h - 1) & 255, ((h - 1) >> 8) & 255, (h - 1) >> 16], 27);
  } else {
    if (keyFrame) b.set([0x9d, 0x01, 0x2a], 23);
    new DataView(b.buffer).setUint16(26, w, true);
    new DataView(b.buffer).setUint16(28, h, true);
  }
  return b;
}

describe("blob sniffing", () => {
  it("reads PNG and lossless WebP dimensions", () => {
    expect(sniffBlob(png(300, 200))).toEqual({ mime: "image/png", w: 300, h: 200 });
    expect(sniffBlob(webp("VP8L", 640, 480))).toEqual({ mime: "image/webp", w: 640, h: 480 });
  });

  it("reads lossy WebP (imported pictures), with or without alpha", () => {
    expect(sniffBlob(lossyWebp("VP8 ", 128, 96))).toEqual({ mime: "image/webp", w: 128, h: 96 });
    expect(sniffBlob(lossyWebp("VP8X", 300, 70000 % 4096))).toEqual({
      mime: "image/webp",
      w: 300,
      h: 70000 % 4096,
    });
  });

  it("rejects broken WebP and anything else", () => {
    expect(() => sniffBlob(lossyWebp("VP8 ", 10, 10, false))).toThrow(/key frame/);
    expect(() => sniffBlob(webp("VP8L", 10, 10).fill(0, 20, 21))).toThrow(/unsupported WebP/);
    expect(() =>
      sniffBlob(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...new Array(30).fill(0)])),
    ).toThrow(BlobError);
  });
});

describe("blob store", () => {
  it("content-addressed: same bytes → same hash, stored once; refs inline ≤ 16 KiB", async () => {
    const store = new MemoryBlobStore();
    const small = png(16, 16);
    const a = await store.put(small, "mask");
    const b = await store.put(small.slice(), "mask");
    expect(a.hash).toBe(b.hash);
    expect(a.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(a.ref).toEqual({
      mime: "image/png",
      w: 16,
      h: 16,
      bytes: small.byteLength,
      kind: "mask",
      inline: small,
    });
    expect(await store.get(a.hash)).toEqual(small);
    const big = await prepareBlob(png(100, 100, 16 * 1024), "patch");
    expect(big.ref.inline).toBeUndefined();
    expect(await store.has("0".repeat(64))).toBe(false);
  });

  it("enforces size and dimension limits", async () => {
    await expect(prepareBlob(new Uint8Array(0), "patch")).rejects.toThrow(/empty/);
    await expect(prepareBlob(png(10, 10, 8 * 1024 * 1024), "patch")).rejects.toThrow(/8 MiB/);
    await expect(prepareBlob(png(9000, 10), "patch")).rejects.toThrow(/dimensions/);
  });

  it("the document holds refs (immutable) and reports which blobs ops reference", async () => {
    const s = newStore();
    const store = new MemoryBlobStore();
    const { hash, ref } = await store.put(png(8, 8), "patch");
    s.transact("local", (tx) => {
      tx.putBlobRef(hash, ref);
      tx.addOp(DEFAULT_LAYER_ID, {
        v: 1,
        id: "AAAAAAAAAAAAAAAB",
        k: "fill",
        by: "u",
        t: 1,
        bbox: [0, 0, 8, 8],
        patch: hash,
        at: [0, 0],
        params: { tolerance: 0, contiguous: true, sampleAll: false, gap: 0, aa: false, color: 0 },
      });
    });
    expect(s.blobRef(hash)).toEqual(ref);
    s.transact("local", (tx) => tx.putBlobRef(hash, { ...ref, kind: "mask" })); // ignored: immutable
    expect(s.blobRef(hash)!.kind).toBe("patch");
    expect([...s.referencedBlobs()]).toEqual([hash]);
    s.undo();
    s.undo();
    expect(s.blobRef(hash)).toEqual(ref); // blob refs aren't undone (interned, like brushes)
    expect(s.referencedBlobs().size).toBe(0);
  });
});
