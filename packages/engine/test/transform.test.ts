import { describe, expect, it } from "vitest";
import { prepareBlob } from "../src/doc/blobs";
import { DEFAULT_LAYER_ID } from "../src/doc/store";
import { validateLayerProps, validateOp } from "../src/doc/schema";
import {
  opHits,
  opsInRect,
  scaleOf,
  snapAffine,
  transformOps,
  withChains,
  type TransformCtx,
} from "../src/doc/transform";
import type { Affine, FillOp, KnownOp, RasterOp, StrokeOp } from "../src/doc/types";
import { lassoFillOp, polygonPoints } from "../src/render/polygon";
import { invert, multiply, placedPatch, placedSource } from "../src/render/placed";
import { planLayer } from "../src/render/sources";
import { encodePng } from "../src/raster/png";
import { decodeSamples, encodeSamples } from "../src/stroke/smp1";
import { brushP, newStore, strokeOp, TEST_BRUSH, USER } from "./fixtures/doc";

const ctxOf = (store: ReturnType<typeof newStore>): TransformCtx => ({
  brushOf: (h) => store.brush(h),
  blobRef: (h) => store.blobRef(h),
});

const line = (pts: [number, number][]) =>
  encodeSamples(
    pts.map(([x, y]) => ({ x, y })),
    {},
  );

/** A 4×3 picture: each pixel a distinct opaque colour. */
function picture(w = 4, h = 3) {
  const rgba = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) rgba.set([i * 17, 255 - i * 9, (i * 53) % 256, 255], i * 4);
  return { w, h, rgba };
}

describe("affine helpers", () => {
  it("multiply / invert round-trip, snap removes floating dust", () => {
    const m: Affine = [0.8, 0.6, -0.6, 0.8, 12, -4];
    const id = multiply(m, invert(m)!);
    expect(snapAffine(id)).toEqual([1, 0, 0, 1, 0, 0]);
    expect(scaleOf([2, 0, 0, 3, 0, 0])).toBeCloseTo(Math.sqrt(6));
  });
});

describe("placed patches", () => {
  it("identity and whole-pixel moves render through the exact patch path", () => {
    const store = newStore();
    const op: RasterOp = {
      v: 1,
      id: "AAAAAAAAAAAAAAAA",
      by: USER,
      t: 1,
      k: "raster",
      bbox: [10, 20, 4, 3],
      place: { patch: "a".repeat(64), at: [0, 0], m: [1, 0, 0, 1, 10, 20] },
    };
    expect(validateOp(op).ok).toBe(true);
    const plan = planLayer([op], () => ({
      mime: "image/png",
      w: 4,
      h: 3,
      bytes: 1,
      kind: "patch",
    }));
    expect(plan.sources[0]).toMatchObject({ kind: "patch", x: 10, y: 20, w: 4, h: 3 });
    void store;
  });

  it("resampling at identity gives the patch's own pixels; a quarter turn maps them exactly", () => {
    const img = picture();
    const id = placedSource(
      { id: "x", place: { patch: "h", at: [0, 0], m: [1, 0, 0, 1, 0, 0] } },
      img,
    )!;
    expect(placedPatch(id, img, 0, 0, 4, 3)!.rgba).toEqual(img.rgba);
    // 90° clockwise about the origin, then moved right by the picture's height.
    const q = placedSource(
      { id: "y", place: { patch: "h", at: [0, 0], m: [0, 1, -1, 0, 3, 0] } },
      img,
    )!;
    expect([q.x, q.y, q.w, q.h]).toEqual([0, 0, 3, 4]);
    const out = placedPatch(q, img, 0, 0, 3, 4)!;
    for (let y = 0; y < 4; y++)
      for (let x = 0; x < 3; x++) {
        // canvas (x, y) ← picture (u, v) with x = 3 − v − 1 … u = y.
        const u = y;
        const v = 2 - x;
        expect([...out.rgba.subarray((y * 3 + x) * 4, (y * 3 + x) * 4 + 4)]).toEqual([
          ...img.rgba.subarray((v * 4 + u) * 4, (v * 4 + u) * 4 + 4),
        ]);
      }
  });

  it("pieces of one picture tile the canvas without gaps or overlaps", () => {
    const left = picture(2, 3);
    const right = picture(2, 3);
    const m: Affine = [0.7, 0.7, -0.7, 0.7, 20, 2];
    const a = placedSource({ id: "a", place: { patch: "a", at: [0, 0], m } }, left)!;
    const b = placedSource({ id: "b", place: { patch: "b", at: [2, 0], m } }, right)!;
    const pa = placedPatch(a, left, 0, 0, 40, 40);
    const pb = placedPatch(b, right, 0, 0, 40, 40);
    let both = 0;
    let one = 0;
    for (let i = 3; i < 40 * 40 * 4; i += 4) {
      const ha = (pa?.rgba[i] ?? 0) > 0;
      const hb = (pb?.rgba[i] ?? 0) > 0;
      if (ha && hb) both++;
      if (ha !== hb) one++;
    }
    expect(both).toBe(0);
    expect(one).toBeGreaterThan(10);
  });
});

describe("transformOps", () => {
  it("moves, scales and turns a stroke: samples, brush size and bbox follow", async () => {
    const store = newStore();
    const brush = await brushP();
    const op = strokeOp(brush, {
      samples: line([
        [10, 10],
        [50, 10],
        [90, 10],
      ]),
    });
    store.transact("local", (tx) => tx.addOp(DEFAULT_LAYER_ID, op, { brush }));
    // Scale ×2 about the origin, then move (100, 50).
    const m: Affine = [2, 0, 0, 2, 100, 50];
    const [r] = await transformOps([op], m, ctxOf(store));
    const next = r.op as StrokeOp;
    expect(next.id).not.toBe(op.id);
    const s = decodeSamples(next.samples);
    expect([...s.x]).toEqual([120, 200, 280]);
    expect([...s.y]).toEqual([70, 70, 70]);
    expect(r.brush!.params.size).toBe(TEST_BRUSH.size * 2);
    expect(next.brush).toBe(r.brush!.hash);
    expect(next.bbox[0]).toBeLessThanOrEqual(120 - 10);
    expect(next.bbox[0] + next.bbox[2]).toBeGreaterThanOrEqual(280 + 10);
    expect(validateOp(next).ok).toBe(true);
    // A plain move keeps the brush.
    const [moved] = await transformOps([op], [1, 0, 0, 1, 5, 5], ctxOf(store));
    expect(moved.brush).toBeUndefined();
    expect((moved.op as StrokeOp).brush).toBe(op.brush);
  });

  it("keeps stroke chains linked through the new ids", async () => {
    const store = newStore();
    const brush = await brushP();
    const a = strokeOp(brush, {
      samples: line([
        [0, 0],
        [10, 0],
      ]),
    });
    const b = strokeOp(brush, {
      samples: line([
        [10, 0],
        [20, 0],
      ]),
      cont: a.id,
    });
    store.transact("local", (tx) => {
      tx.addOp(DEFAULT_LAYER_ID, a, { brush });
      tx.addOp(DEFAULT_LAYER_ID, b);
    });
    expect([...withChains([a, b], new Set([b.id]))].sort()).toEqual([a.id, b.id].sort());
    const out = await transformOps([a, b], [1, 0, 0, 1, 3, 0], ctxOf(store));
    expect((out[1].op as StrokeOp).cont).toBe(out[0].op.id);
    expect(out[0].op.bbox).toEqual(out[1].op.bbox);
  });

  it("lasso shapes compose their affine; fills become placed patches of the same blob", async () => {
    const store = newStore();
    const shape = lassoFillOp([0, 0, 40, 0, 40, 40, 0, 40], 0xff0000, USER)!;
    const bytes = await encodePng(picture().rgba, 4, 3);
    const { hash, ref } = await prepareBlob(bytes, "patch");
    const fill: FillOp = {
      v: 1,
      id: "FFFFFFFFFFFFFFFF",
      by: USER,
      t: 1,
      k: "fill",
      bbox: [5, 6, 4, 3],
      patch: hash,
      at: [5, 6],
      params: { tolerance: 0, contiguous: true, sampleAll: true, gap: 0, aa: false, color: 0 },
    };
    store.transact("local", (tx) => {
      tx.putBlobRef(hash, ref);
      tx.addOp(DEFAULT_LAYER_ID, shape);
      tx.addOp(DEFAULT_LAYER_ID, fill);
    });
    const turn: Affine = [0, 1, -1, 0, 100, 0];
    const [s2, f2] = await transformOps([shape, fill], turn, ctxOf(store));
    const pts = polygonPoints(s2.op as typeof shape);
    expect([pts[0], pts[1]]).toEqual([100, 0]);
    expect([pts[2], pts[3]]).toEqual([100, 40]);
    expect(f2.op).toMatchObject({ k: "raster", place: { patch: hash, at: [5, 6], m: turn } });
    expect(validateOp(f2.op).ok).toBe(true);
    // A whole-pixel move keeps a fill a fill.
    const [f3] = await transformOps([fill], [1, 0, 0, 1, 2, 3], ctxOf(store));
    expect(f3.op).toMatchObject({ k: "fill", at: [7, 9], bbox: [7, 9, 4, 3] });
  });

  it("replaceOp keeps the layer order and is one undo step", async () => {
    const store = newStore();
    const brush = await brushP();
    const ops = [0, 1, 2].map((i) =>
      strokeOp(brush, {
        samples: line([
          [i * 10, 0],
          [i * 10 + 5, 0],
        ]),
      }),
    );
    store.transact("local", (tx) => {
      for (const op of ops) tx.addOp(DEFAULT_LAYER_ID, op, { brush });
    });
    const [r] = await transformOps([ops[1]], [1, 0, 0, 1, 0, 30], ctxOf(store));
    store.transact("local", (tx) =>
      tx.replaceOp(DEFAULT_LAYER_ID, r.oldId, r.op, r.brush ? { brush: r.brush } : {}),
    );
    expect(store.ops(DEFAULT_LAYER_ID).map((o) => o.id)).toEqual([ops[0].id, r.op.id, ops[2].id]);
    store.undo();
    expect(store.ops(DEFAULT_LAYER_ID).map((o) => o.id)).toEqual(ops.map((o) => o.id));
  });
});

describe("selection hit tests", () => {
  it("touching counts; a rectangle inside a filled shape counts; far away doesn't", async () => {
    const store = newStore();
    const brush = await brushP();
    const stroke = strokeOp(brush, {
      samples: line([
        [0, 100],
        [200, 100],
      ]),
      bbox: [-6, 94, 212, 12],
    });
    const shape = lassoFillOp([300, 300, 500, 300, 500, 500, 300, 500], 0x00ff00, USER)!;
    const ops: KnownOp[] = [stroke, shape];
    const ctx = { brushOf: () => TEST_BRUSH, blobRef: () => undefined };
    expect(opHits(stroke, { x: 90, y: 80, w: 20, h: 15 }, ctx)).toBe(true); // within the brush radius
    expect(opHits(stroke, { x: 90, y: 50, w: 20, h: 20 }, ctx)).toBe(false);
    expect(opHits(shape, { x: 390, y: 390, w: 20, h: 20 }, ctx)).toBe(true);
    expect([...opsInRect(ops, { x: 0, y: 0, w: 1000, h: 1000 }, ctx)].length).toBe(2);
    void store;
  });
});

describe("image layers", () => {
  it("layer kind 'image' is valid and kept by the store", () => {
    const store = newStore();
    let id = "";
    store.transact("local", (tx) => {
      id = tx.addLayer({ name: "photo.png", createdBy: USER, kind: "image" });
    });
    expect(store.layer(id)!.kind).toBe("image");
    expect(store.layer(DEFAULT_LAYER_ID)!.kind).toBeUndefined();
    expect(validateLayerProps({ ...store.layer(id)!, id: undefined, opCount: undefined }).ok).toBe(
      false,
    ); // extra keys are still refused
  });
});
