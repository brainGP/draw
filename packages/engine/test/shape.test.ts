import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { geometricShapeOp, shapeContour, type ShapeKind } from "../src/tools/shape";
import { validateOp } from "../src/doc/schema";
import { transformOps } from "../src/doc/transform";
import { DEFAULT_LAYER_ID } from "../src/doc/store";
import { polygonPatch, polygonPoints } from "../src/render/polygon";
import { planLayer } from "../src/render/sources";
import { newStore, USER } from "./fixtures/doc";

const kinds: ShapeKind[] = ["line", "rectangle", "triangle", "pentagon"];
const make = (kind: ShapeKind, filled = false) =>
  geometricShapeOp(
    shapeContour(kind, { x: 20, y: 20 }, { x: 100, y: 100 }, 4, filled)!,
    0x123456,
    USER,
  );

describe("geometric shapes on the existing polygon pipeline", () => {
  it("keeps sub-half-pixel lines instead of treating short drags as clicks", () => {
    for (const delta of [0.001, 0.125, 0.25, 0.49]) {
      for (const [dx, dy] of [
        [delta, 0],
        [0, delta],
        [delta, delta],
      ]) {
        const pts = shapeContour("line", { x: 20, y: 20 }, { x: 20 + dx, y: 20 + dy }, 3);
        expect(pts, `short line ${dx}, ${dy}`).not.toBeNull();
        const op = geometricShapeOp(pts!, 0, USER);
        expect(validateOp(op).ok).toBe(true);
        const pixels = polygonPatch(
          { pts: polygonPoints(op), color: 0, opacity: 1, aa: true },
          16,
          16,
          8,
          8,
        );
        expect(pixels?.rgba.some((v, i) => i % 4 === 3 && v > 0)).toBe(true);
      }
    }
  });

  it("small representable closed shapes are not discarded by a canvas-size threshold", () => {
    for (const kind of kinds.filter((k) => k !== "line")) {
      for (const filled of [true, false]) {
        expect(
          shapeContour(kind, { x: 20, y: 20 }, { x: 20.25, y: 20.25 }, 3, filled),
          kind,
        ).not.toBeNull();
      }
    }
  });

  it("a short quarter-pixel-width line remains visible after rasterization", () => {
    const pts = shapeContour("line", { x: 20, y: 20 }, { x: 20.001, y: 20 }, 0.25)!;
    const op = geometricShapeOp(pts, 0x123456, USER);
    const pixels = polygonPatch(
      { pts: polygonPoints(op), color: 0x123456, opacity: 1, aa: true },
      16,
      16,
      8,
      8,
    );
    expect(pixels).not.toBeNull();
    expect(pixels?.rgba.some((v, i) => i % 4 === 3 && v > 0)).toBe(true);
  });

  it("the smallest representable filled shapes remain visible in committed pixels", () => {
    for (const kind of kinds.filter((k) => k !== "line")) {
      const pts = shapeContour(kind, { x: 20, y: 20 }, { x: 20.125, y: 20.125 }, 3, true)!;
      expect(pts, kind).not.toBeNull();
      const op = geometricShapeOp(pts, 0, USER);
      const pixels = polygonPatch(
        { pts: polygonPoints(op), color: 0, opacity: 1, aa: true },
        16,
        16,
        8,
        8,
      );
      expect(pixels, kind).not.toBeNull();
      expect(
        pixels?.rgba.some((v, i) => i % 4 === 3 && v > 0),
        kind,
      ).toBe(true);
    }
  });
  for (const kind of kinds) {
    it(`${kind}: valid, renderable, bounded geometry in either drag direction`, () => {
      const op = make(kind);
      expect(validateOp(op).ok).toBe(true);
      const plan = planLayer([op], () => undefined);
      expect(plan.sources).toHaveLength(1);
      expect(plan.pending).toEqual({});
      expect(plan.sources[0].kind).toBe("polygon");
      const pts = polygonPoints(op);
      expect(
        polygonPatch({ pts, color: 0x123456, opacity: 1, aa: true }, 0, 0, 128, 128),
      ).not.toBeNull();
      expect(op.pts.length).toBeLessThan(80);
      const reversed = shapeContour(kind, { x: 100, y: 100 }, { x: 20, y: 20 }, 4)!;
      expect(validateOp(geometricShapeOp(reversed, 0x123456, USER)).ok).toBe(true);
    });

    it(`${kind}: move, scale, rotate, undo/redo and replica reload preserve geometry`, async () => {
      const store = newStore();
      const op = make(kind);
      store.transact("local", (tx) => tx.addOp(DEFAULT_LAYER_ID, op));
      const m: [number, number, number, number, number, number] = [0, 2, -2, 0, 240, 10];
      const [replacement] = await transformOps([op], m, {
        brushOf: (hash) => store.brush(hash),
        blobRef: (hash) => store.blobRef(hash),
      });
      expect(validateOp(replacement.op).ok).toBe(true);
      expect(replacement.op.k).toBe("shape");
      const transformed = polygonPoints(replacement.op as typeof op);
      const original = polygonPoints(op);
      for (let i = 0; i < original.length; i += 2) {
        expect(transformed[i]).toBeCloseTo(240 - 2 * original[i + 1]);
        expect(transformed[i + 1]).toBeCloseTo(10 + 2 * original[i]);
      }
      store.transact("local", (tx) => {
        tx.removeOp(DEFAULT_LAYER_ID, op.id);
        tx.addOp(DEFAULT_LAYER_ID, replacement.op);
      });
      expect(store.ops(DEFAULT_LAYER_ID)).toEqual([replacement.op]);
      store.undo();
      expect(store.ops(DEFAULT_LAYER_ID)).toEqual([op]);
      store.redo();
      expect(store.ops(DEFAULT_LAYER_ID)).toEqual([replacement.op]);
      const doc = new Y.Doc();
      Y.applyUpdate(doc, Y.encodeStateAsUpdate(store.doc));
      const replica = newStore(doc);
      expect(replica.ops(DEFAULT_LAYER_ID)).toEqual([replacement.op]);
      store.destroy();
      replica.destroy();
    });
  }

  it("outline centres stay transparent; filled shapes cover the centre", () => {
    for (const kind of kinds.filter((k) => k !== "line")) {
      for (const filled of [false, true]) {
        const op = make(kind, filled);
        const img = polygonPatch(
          { pts: polygonPoints(op), color: 0x123456, opacity: 1, aa: true },
          0,
          0,
          128,
          128,
        )!;
        expect(img.rgba[(60 * 128 + 60) * 4 + 3]).toBe(filled ? 255 : 0);
      }
    }
  });

  it("Shift constrains rectangles to squares and lines to 45-degree directions", () => {
    const a = geometricShapeOp(
      shapeContour("rectangle", { x: 10, y: 10 }, { x: 70, y: 25 }, 2, true, true)!,
      0,
      USER,
    );
    expect(a.bbox[2]).toBe(a.bbox[3]);
    const pts = shapeContour("line", { x: 10, y: 10 }, { x: 70, y: 15 }, 4, false, true)!;
    const b = geometricShapeOp(pts, 0, USER);
    expect(b.bbox[3]).toBe(4);
  });

  it("rejects zero-length, nonfinite and out-of-range input without invalid records", () => {
    expect(shapeContour("line", { x: 1, y: 1 }, { x: 1, y: 1 }, 2)).toBeNull();
    expect(shapeContour("rectangle", { x: 1, y: 1 }, { x: 1, y: 20 }, 2)).toBeNull();
    for (const n of [NaN, Infinity, -Infinity, 1e20]) {
      expect(shapeContour("line", { x: n, y: 0 }, { x: 30, y: 30 }, 2)).toBeNull();
    }
    expect(shapeContour("line", { x: 0, y: 0 }, { x: 30, y: 30 }, 0)).toBeNull();
  });

  it("very narrow outlines never create inverted hollow interiors", () => {
    const op = geometricShapeOp(
      shapeContour("rectangle", { x: 30, y: 30 }, { x: 32, y: 70 }, 10)!,
      0,
      USER,
    );
    const img = polygonPatch(
      { pts: polygonPoints(op), color: 0, opacity: 1, aa: true },
      0,
      0,
      100,
      100,
    )!;
    expect(img.rgba[(50 * 100 + 31) * 4 + 3]).toBe(255);
  });

  it("acute triangle corners have bounded miter extent", () => {
    const op = geometricShapeOp(
      shapeContour("triangle", { x: 0, y: 0 }, { x: 1, y: 8000 }, 100)!,
      0,
      USER,
    );
    expect(op.bbox[2]).toBeLessThan(500);
    expect(op.bbox[3]).toBeLessThan(8500);
  });

  it("friends' concurrent shapes converge, duplicate deliveries are idempotent and undo stays local", () => {
    const a = newStore();
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(a.doc));
    const b = newStore(doc);
    const beforeA = Y.encodeStateVector(a.doc);
    const beforeB = Y.encodeStateVector(b.doc);
    const alice = make("line");
    const bob = { ...make("pentagon", true), by: "friend" };
    a.transact("local", (tx) => tx.addOp(DEFAULT_LAYER_ID, alice));
    b.transact("local", (tx) => tx.addOp(DEFAULT_LAYER_ID, bob));
    const updateA = Y.encodeStateAsUpdate(a.doc, beforeA);
    const updateB = Y.encodeStateAsUpdate(b.doc, beforeB);
    Y.applyUpdate(a.doc, updateB);
    Y.applyUpdate(a.doc, updateB);
    Y.applyUpdate(b.doc, updateA);
    Y.applyUpdate(b.doc, updateA);
    expect(a.ops(DEFAULT_LAYER_ID)).toEqual(b.ops(DEFAULT_LAYER_ID));
    expect(a.ops(DEFAULT_LAYER_ID)).toHaveLength(2);
    const syncPoint = Y.encodeStateVector(b.doc);
    a.undo();
    Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc, syncPoint));
    expect(a.ops(DEFAULT_LAYER_ID)).toEqual([bob]);
    expect(b.ops(DEFAULT_LAYER_ID)).toEqual([bob]);
    const nextSync = Y.encodeStateVector(b.doc);
    a.redo();
    Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc, nextSync));
    expect(a.ops(DEFAULT_LAYER_ID)).toEqual(b.ops(DEFAULT_LAYER_ID));
    expect(a.ops(DEFAULT_LAYER_ID)).toHaveLength(2);
    a.destroy();
    b.destroy();
  });
});
