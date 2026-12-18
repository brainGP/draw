import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { prepareEpochCheckpoint } from "../src/doc/checkpoint";
import { prepareBlob } from "../src/doc/blobs";
import { createDocStore } from "../src/doc/store";
import { newId } from "../src/core/id";
import { inspectDocumentState } from "../src/doc/structure";
import { newStore, USER, brushP, strokeOp } from "./fixtures/doc";

// Valid 1×1 PNG. Asset identity is checked cryptographically by the checkpoint builder.
const png = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8V8AAAAASUVORK5CYII=",
  ),
  (c) => c.charCodeAt(0),
);

describe("explicit new-epoch checkpoints", () => {
  it("refuses pending dependencies without changing their encoded evidence", async () => {
    const source = newStore(new Y.Doc({ gc: false }));
    const base = source.encodeDiff(),
      before = source.encodeStateVector();
    source.doc.getArray("layerOrder").push([source.layerIds()[0]]);
    const afterDependency = source.encodeStateVector();
    source.doc.getArray("layerOrder").push([source.layerIds()[0]]);
    const pending = new Y.Doc({ gc: false });
    Y.applyUpdate(pending, base);
    Y.applyUpdate(pending, source.encodeDiff(afterDependency));
    const bytes = Y.encodeStateAsUpdate(pending),
      saved = bytes.slice();
    expect(inspectDocumentState(bytes)).toMatchObject({ pending: true });
    await expect(prepareEpochCheckpoint(bytes)).rejects.toThrow(/pending/);
    expect(bytes).toEqual(saved);
    expect(source.encodeDiff(before).length).toBeGreaterThan(0);
    pending.destroy();
    source.destroy();
    source.doc.destroy();
  });

  it("retains valid unordered live layers and refuses dangling references rather than dropping artwork", async () => {
    const source = newStore(new Y.Doc({ gc: false }));
    const id = source.layerIds()[0];
    source.doc.getArray("layerOrder").delete(0, 1);
    const checkpoint = await prepareEpochCheckpoint(source.encodeDiff());
    const doc = new Y.Doc({ gc: false });
    Y.applyUpdate(doc, checkpoint.update);
    expect(doc.getMap("layers").has(id)).toBe(true);
    expect(doc.getArray("layerOrder").toArray()).toEqual([]);
    source.doc.getArray("layerOrder").push(["missing"]);
    await expect(prepareEpochCheckpoint(source.encodeDiff())).rejects.toThrow(/missing/);
    doc.destroy();
    source.destroy();
    source.doc.destroy();
  });
  it("removes deleted image layers and unreachable assets only from the new identity", async () => {
    const source = newStore(new Y.Doc({ gc: false }));
    const blob = await prepareBlob(png, "patch");
    source.transact("local", (tx) => {
      tx.putBlobRef(blob.hash, blob.ref);
      for (let i = 0; i < 4; i++) {
        const id = tx.addLayer({ name: `Image ${i}`, kind: "image", createdBy: USER });
        tx.addOp(id, {
          v: 1,
          k: "raster",
          id: newId(),
          by: USER,
          t: i,
          bbox: [0, 0, 1, 1],
          place: { patch: blob.hash, at: [0, 0] },
        });
        tx.deleteLayer(id);
      }
    });
    const original = source.encodeDiff(),
      saved = original.slice();
    const result = await prepareEpochCheckpoint(original);
    expect(result).toMatchObject({ layers: 1, removedLayers: 4, removedBlobs: 1 });
    const baseline = newStore();
    expect(result.update.byteLength).toBeLessThan(baseline.encodeDiff().byteLength + 100);
    baseline.destroy();
    baseline.doc.destroy();
    expect(original).toEqual(saved);
    expect(source.doc.getMap("layers").size).toBe(5);
    expect(source.doc.getMap("blobs").size).toBe(1);
    expect(inspectDocumentState(result.update)).toMatchObject({
      status: "valid",
      pending: false,
      historyUnassessable: false,
      emptyCleanup: "empty",
    });
    source.destroy();
    source.doc.destroy();
  });

  it("preserves hidden/locked live layers, operation IDs and all reachable binary bytes", async () => {
    const s = newStore(),
      brush = await brushP(),
      blob = await prepareBlob(png, "mask");
    const layer = s.layerIds()[0];
    s.transact("local", (tx) => {
      tx.putBlobRef(blob.hash, blob.ref);
      tx.addOp(layer, strokeOp(brush, { clip: blob.hash }), { brush });
      tx.updateLayer(layer, { visible: false, locked: true, opacity: 0.4, blend: "multiply" });
    });
    const result = await prepareEpochCheckpoint(s.encodeDiff()),
      restored = createDocStore();
    restored.applyRemoteUpdate(result.update);
    expect(restored.layers()).toEqual(s.layers());
    expect(restored.ops(layer)).toEqual(s.ops(layer));
    expect(restored.blobRef(blob.hash)).toEqual(blob.ref);
    expect(restored.brush(brush.hash)).toEqual(brush.params);
    expect(restored.canUndo()).toBe(false);
    s.destroy();
    s.doc.destroy();
    restored.destroy();
    restored.doc.destroy();
  });

  it("refuses unsupported operations without altering original bytes", async () => {
    const s = newStore();
    const layer = s.doc.getMap<Y.Map<unknown>>("layers").get(s.layerIds()[0])!;
    (layer.get("ops") as Y.Array<unknown>).push([{ id: newId(), k: "future", v: 2 }]);
    const state = s.encodeDiff(),
      saved = state.slice();
    await expect(prepareEpochCheckpoint(state)).rejects.toThrow(/unsupported/);
    expect(state).toEqual(saved);
    s.destroy();
    s.doc.destroy();
  });

  it("refuses a blob whose declared content hash does not match its retained bytes", async () => {
    const s = newStore(),
      blob = await prepareBlob(png, "patch"),
      fakeHash = "a".repeat(64);
    s.transact("local", (tx) => {
      tx.putBlobRef(fakeHash, blob.ref);
      tx.addOp(s.layerIds()[0], {
        v: 1,
        k: "raster",
        id: newId(),
        by: USER,
        t: 0,
        bbox: [0, 0, 1, 1],
        place: { patch: fakeHash, at: [0, 0] },
      });
    });
    await expect(prepareEpochCheckpoint(s.encodeDiff())).rejects.toThrow(/content hash/);
    s.destroy();
    s.doc.destroy();
  });
});
