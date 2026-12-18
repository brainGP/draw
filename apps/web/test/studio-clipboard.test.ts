import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as engine from "@drawtogether/engine";
import { Studio } from "@/lib/drawing/studio";
import { clipboard, type Clip } from "@/lib/drawing/clipboard";
import { newStore } from "../../../packages/engine/test/fixtures/doc";

// Real Studio methods, engine transforms, Yjs document and transaction/undo boundaries.
// Only rendering/animation are fake: these tests do not claim GPU or IndexedDB evidence.
const png = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8V8AAAAASUVORK5CYII=",
  ),
  (c) => c.charCodeAt(0),
);
const shape = () => engine.lassoFillOp([10, 10, 30, 10, 30, 30], 0, "u1")!;
const clip = (ops: engine.KnownOp[]): Clip => ({
  id: engine.newId(),
  canvasId: "source",
  brushes: {},
  pastes: 0,
  bounds: { x: 0, y: 0, w: 30, h: 30 },
  parts: [{ layerId: "source-layer", image: false, ops }],
});

function harness() {
  const store = newStore(),
    layerId = store.layerIds()[0];
  const studio = new Studio({
    project: { id: "target", role: "owner", canvasWidth: 2048, canvasHeight: 1536 } as never,
    userId: "u1",
    serverSave: false,
  });
  Object.assign(studio, {
    engine,
    store,
    renderer: {
      camera: { scale: 1, tx: 0, ty: 0, rotation: 0 },
      renderOps: async () => null,
    },
  });
  Object.assign(studio.getState(), {
    tool: "select",
    activeLayerId: layerId,
    layers: store.layers(),
  });
  return {
    studio,
    store,
    layerId,
    close() {
      store.destroy();
      store.doc.destroy();
    },
  };
}

beforeEach(() => {
  clipboard.set(null);
  vi.stubGlobal(
    "requestAnimationFrame",
    vi.fn(() => 1),
  );
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
});
afterEach(() => vi.unstubAllGlobals());

describe("Studio clipboard with real Yjs persistence boundaries", () => {
  it.each(["copySelection", "cutSelection"] as const)(
    "%s rejection preserves bytes, selection and both undo stacks",
    async (action) => {
      const h = harness();
      try {
        const asset = await engine.prepareBlob(png, "mask");
        const erase: engine.RasterOp = {
          v: 1,
          id: engine.newId(),
          by: "u1",
          t: 1,
          k: "raster",
          bbox: [0, 0, 1, 1],
          erase: { mask: asset.hash, at: [0, 0] },
        };
        const ordinary = shape();
        h.store.transact("local", (tx) => {
          tx.putBlobRef(asset.hash, asset.ref);
          tx.addOp(h.layerId, ordinary);
          tx.addOp(h.layerId, erase);
        });
        h.store.transact("local", (tx) => tx.addOp(h.layerId, shape()));
        h.store.undo(); // Keep real undo AND redo entries present when rejecting Copy/Cut.
        expect(h.store.canUndo()).toBe(true);
        expect(h.store.canRedo()).toBe(true);
        const selection = {
          parts: [
            {
              layerId: h.layerId,
              ids: new Set([ordinary.id, erase.id]),
              image: false,
              preview: null,
            },
          ],
          base: { x: 0, y: 0, w: 30, h: 30 },
          m: [1, 0, 0, 1, 5, 6],
          history: [],
        };
        Object.assign(h.studio, { session: selection });
        const publicSelection = {
          layers: [h.layerId],
          count: 2,
          image: false,
          changed: true,
          busy: false,
        };
        Object.assign(h.studio.getState(), { selection: publicSelection });
        const manager = (
          h.store as unknown as { undoManager: { undoStack: unknown[]; redoStack: unknown[] } }
        ).undoManager;
        const undo = [...manager.undoStack],
          redo = [...manager.redoStack];
        const before = h.store.encodeDiff(),
          selected = structuredClone(selection);
        const oldClip = clip([ordinary]);
        clipboard.set(oldClip);
        const transaction = vi.spyOn(h.store, "transact"),
          committed = vi.fn();
        h.studio.onCommit(committed);
        expect(await h.studio[action]()).toBe(false);
        expect(transaction).not.toHaveBeenCalled();
        expect(committed).not.toHaveBeenCalled();
        expect(h.store.encodeDiff()).toEqual(before);
        expect((h.studio as unknown as { session: unknown }).session).toBe(selection);
        expect(selection).toEqual(selected);
        expect(h.studio.getState().selection).toBe(publicSelection);
        expect(manager.undoStack).toEqual(undo);
        expect(manager.redoStack).toEqual(redo);
        expect(h.store.canUndo()).toBe(true);
        expect(h.store.canRedo()).toBe(true);
        expect(clipboard.get()).toBe(oldClip);
      } finally {
        h.close();
      }
    },
  );

  it("pastes supported records once, reports skipped dependencies, and undo/redo restores exactly that transaction", async () => {
    const h = harness();
    try {
      const ordinary = shape(),
        missing = { ...shape(), clip: "a".repeat(64) };
      const unsupported = { ...shape(), v: 2 } as unknown as engine.KnownOp;
      const copied = clip([ordinary, missing, unsupported]);
      clipboard.set(copied);
      const original = structuredClone(copied),
        committed = vi.fn();
      h.studio.onCommit(committed);
      const transaction = vi.spyOn(h.store, "transact");
      expect(await h.studio.pasteClip()).toBe(true);
      expect(transaction).toHaveBeenCalledOnce();
      expect(committed).toHaveBeenCalledOnce();
      const ops = h.store.ops(h.layerId);
      expect(ops).toHaveLength(1);
      expect(ops[0].id).not.toBe(ordinary.id);
      expect(h.studio.getState().selection?.count).toBe(1);
      expect(h.studio.getState().toolNotice).toContain("Some items were skipped");
      expect(copied.parts).toEqual(original.parts);
      expect(engine.inspectDocument(h.store.doc)).toMatchObject({
        status: "valid",
        missingReferences: 0,
      });
      expect(h.store.undo()).toBe(true);
      expect(h.store.ops(h.layerId)).toEqual([]);
      expect(h.store.redo()).toBe(true);
      expect(h.store.ops(h.layerId)).toEqual(ops);
    } finally {
      h.close();
    }
  });

  it("Studio paste uses validated target clip-mask/text assets in a real atomic transaction", async () => {
    const h = harness();
    try {
      const asset = await engine.prepareBlob(png, "text");
      h.store.transact("local", (tx) => tx.putBlobRef(asset.hash, asset.ref));
      const text: engine.TextOp = {
        v: 1,
        id: engine.newId(),
        by: "u1",
        t: 1,
        bbox: [0, 0, 1, 1],
        k: "text",
        text: "hello",
        font: { family: "inter", weight: 400, italic: false, size: 24 },
        color: 0,
        align: "left",
        lineHeight: 1.2,
        m: [1, 0, 0, 1, 0, 0],
        raster: asset.hash,
      };
      clipboard.set(clip([{ ...shape(), clip: asset.hash }, text]));
      const transaction = vi.spyOn(h.store, "transact");
      expect(await h.studio.pasteClip()).toBe(true);
      expect(transaction).toHaveBeenCalledOnce();
      expect(h.store.ops(h.layerId)).toHaveLength(2);
      expect(h.store.blobRef(asset.hash)?.inline).toEqual(png);
      expect(engine.inspectDocument(h.store.doc)).toMatchObject({
        status: "valid",
        missingReferences: 0,
      });
      expect(h.store.undo()).toBe(true);
      expect(h.store.ops(h.layerId)).toEqual([]);
      expect(h.store.redo()).toBe(true);
      expect(h.store.ops(h.layerId)).toHaveLength(2);
    } finally {
      h.close();
    }
  });

  it("missing assets reject a real paste without document, history or commit changes", async () => {
    const h = harness();
    try {
      clipboard.set(clip([{ ...shape(), clip: "b".repeat(64) }]));
      const before = h.store.encodeDiff(),
        transaction = vi.spyOn(h.store, "transact");
      expect(await h.studio.pasteClip()).toBe(false);
      expect(transaction).not.toHaveBeenCalled();
      expect(h.store.encodeDiff()).toEqual(before);
      expect(h.store.canUndo()).toBe(false);
      expect(h.store.canRedo()).toBe(false);
    } finally {
      h.close();
    }
  });
});
