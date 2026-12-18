import { describe, expect, it } from "vitest";
import * as engine from "@drawtogether/engine";
import { clipboardAssets } from "@/lib/drawing/clipboard";
import { newStore } from "../../../packages/engine/test/fixtures/doc";

const png = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8V8AAAAASUVORK5CYII=",
  ),
  (c) => c.charCodeAt(0),
);
const base = () => ({
  v: 1 as const,
  id: engine.newId(),
  by: "u1",
  t: 0,
  bbox: [0, 0, 1, 1] as engine.BBox,
});
function records(hash: string): engine.KnownOp[] {
  return [
    { ...engine.lassoFillOp([0, 0, 10, 0, 10, 10], 0, "u1")!, clip: hash },
    {
      ...base(),
      k: "text",
      text: "hi",
      font: { family: "inter", weight: 400, italic: false, size: 24 },
      color: 0,
      align: "left",
      lineHeight: 1.2,
      m: [1, 0, 0, 1, 0, 0],
      raster: hash,
    },
    {
      ...base(),
      k: "fill",
      patch: hash,
      at: [0, 0],
      params: { tolerance: 32, contiguous: true, sampleAll: false, gap: 0, aa: true, color: 0 },
    },
    { ...base(), k: "raster", place: { patch: hash, at: [0, 0] } },
  ];
}

describe("clipboard dependency admission", () => {
  it("validates available clip masks, text rasters, fill and placed-image data", async () => {
    const asset = await engine.prepareBlob(png, "patch");
    for (const op of records(asset.hash)) {
      const result = await clipboardAssets(op, engine, (hash) =>
        hash === asset.hash ? asset.ref : undefined,
      );
      expect(result.status).toBe("available");
      if (result.status === "available") expect(result.refs.get(asset.hash)).toBe(asset.ref);
    }
  });
  it("reports missing assets for every supported dependency-bearing kind", async () => {
    const asset = await engine.prepareBlob(png, "patch");
    for (const op of records(asset.hash))
      expect(await clipboardAssets(op, engine, () => undefined)).toEqual({ status: "missing" });
  });
  it("rejects malformed, unavailable external, wrong-hash and mismatched-header assets", async () => {
    const asset = await engine.prepareBlob(png, "text");
    const damaged = png.slice();
    damaged[damaged.length - 1] ^= 1;
    const external = { ...asset.ref, inline: undefined };
    const invalid = [
      external,
      { ...asset.ref, w: 0 },
      { ...asset.ref, inline: damaged },
      { ...asset.ref, w: 2 },
    ];
    for (const ref of invalid)
      expect(await clipboardAssets(records(asset.hash)[1], engine, () => ref)).toEqual({
        status: "unsupported",
      });
    const hash = await engine.blobHash(new Uint8Array([1, 2, 3]));
    expect(
      await clipboardAssets(records(hash)[1], engine, () => ({
        ...asset.ref,
        bytes: 3,
        inline: new Uint8Array([1, 2, 3]),
      })),
    ).toEqual({ status: "unsupported" });
  });
  it("explicitly rejects unknown versions and raster erase records that cannot be preserved by transformOps", async () => {
    const asset = await engine.prepareBlob(png, "mask");
    for (const op of [
      { ...records(asset.hash)[0], v: 2 },
      { ...base(), k: "future", v: 1 },
      { ...base(), k: "raster", erase: { mask: asset.hash, at: [0, 0] } },
    ]) {
      expect(await clipboardAssets(op, engine, () => asset.ref)).toEqual({ status: "unsupported" });
    }
  });
  it("cross-canvas admission never inserts dangling text/clip references; available target assets remain intact", async () => {
    const asset = await engine.prepareBlob(png, "patch"),
      target = newStore();
    const before = target.encodeDiff();
    try {
      for (const op of records(asset.hash).slice(0, 2))
        expect((await clipboardAssets(op, engine, (h) => target.blobRef(h))).status).toBe(
          "missing",
        );
      expect(target.encodeDiff()).toEqual(before);
      target.transact("local", (tx) => tx.putBlobRef(asset.hash, asset.ref));
      for (const op of records(asset.hash).slice(0, 2)) {
        const result = await clipboardAssets(op, engine, (h) => target.blobRef(h));
        expect(result.status).toBe("available");
        const copies = await engine.transformOps(
          [op],
          [1, 0, 0, 1, 2, 2],
          { brushOf: (h) => target.brush(h), blobRef: (h) => target.blobRef(h) },
          { author: "u2" },
        );
        target.transact("local", (tx) => {
          for (const copy of copies) tx.addOp(target.layerIds()[0], copy.op);
        });
      }
      expect(engine.inspectDocument(target.doc)).toMatchObject({
        status: "valid",
        missingReferences: 0,
      });
      expect(target.blobRef(asset.hash)?.inline).toEqual(png);
    } finally {
      target.destroy();
      target.doc.destroy();
    }
  });
});
