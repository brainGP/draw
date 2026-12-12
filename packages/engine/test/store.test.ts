import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  DEFAULT_LAYER_ID,
  DocReadOnlyError,
  DocValidationError,
  UNDO_DEPTH,
  YDocStore,
} from "../src/doc/store";
import { brushP, newStore, strokeOp, sync, USER } from "./fixtures/doc";

describe("initialization", () => {
  it("creates meta and one layer from project settings; idempotent; not undoable", () => {
    const s = newStore();
    expect(s.meta).toEqual({
      schemaVersion: 1,
      width: 2048,
      height: 1536,
      background: { color: 0xffffff, transparent: false },
      createdAt: 1_797_000_000_000,
    });
    expect(s.layers().map((l) => [l.id, l.name])).toEqual([[DEFAULT_LAYER_ID, "Layer 1"]]);
    expect(
      s.initialize(
        { width: 16, height: 16, background: { color: 0, transparent: true }, createdAt: 0 },
        { name: "x", createdBy: USER },
      ),
    ).toBe(false);
    expect(s.meta!.width).toBe(2048);
    expect(s.canUndo()).toBe(false); // the user can't undo the canvas into nothing
    expect(s.hasArtwork()).toBe(false);
  });

  it("rejects invalid canvas settings and local edits before initialization", () => {
    const s = new YDocStore();
    expect(() =>
      s.initialize(
        { width: 9000, height: 10, background: { color: 0, transparent: false }, createdAt: 0 },
        { name: "L", createdBy: USER },
      ),
    ).toThrow(DocValidationError);
    expect(() => s.transact("local", () => {})).toThrow(/not initialized/);
  });
});

describe("undo / redo (exit criterion: one op = one undo step)", () => {
  it("each committed op is exactly one undo step, in reverse order", async () => {
    const s = newStore();
    const b = await brushP();
    const ops = [strokeOp(b, {}, 1), strokeOp(b, {}, 2), strokeOp(b, {}, 3)];
    for (const op of ops) s.transact("local", (tx) => tx.addOp(DEFAULT_LAYER_ID, op, { brush: b }));
    const ids = () => s.ops(DEFAULT_LAYER_ID).map((o) => o.id);
    expect(ids()).toEqual(ops.map((o) => o.id));

    expect(s.undo()).toBe(true);
    expect(ids()).toEqual([ops[0].id, ops[1].id]);
    expect(s.undo()).toBe(true);
    expect(ids()).toEqual([ops[0].id]);
    expect(s.redo()).toBe(true);
    expect(ids()).toEqual([ops[0].id, ops[1].id]);
    expect(s.undo() && s.undo()).toBe(true);
    expect(ids()).toEqual([]);
    expect(s.undo()).toBe(false);
  });

  it("commits made back-to-back (no delay) still stay separate steps (captureTimeout 0)", async () => {
    const s = newStore();
    const b = await brushP();
    for (let i = 0; i < 20; i++)
      s.transact("local", (tx) => tx.addOp(DEFAULT_LAYER_ID, strokeOp(b, {}, i), { brush: b }));
    s.undo();
    expect(s.ops(DEFAULT_LAYER_ID)).toHaveLength(19);
  });

  it("one transaction with several changes is one step", async () => {
    const s = newStore();
    const b = await brushP();
    s.transact("local", (tx) => {
      const id = tx.addLayer({ name: "Ink", createdBy: USER });
      tx.addOp(id, strokeOp(b), { brush: b });
      tx.updateLayer(DEFAULT_LAYER_ID, { opacity: 0.5 });
    });
    expect(s.layers()).toHaveLength(2);
    s.undo();
    expect(s.layers()).toHaveLength(1);
    expect(s.layer(DEFAULT_LAYER_ID)!.opacity).toBe(1);
  });

  it("a new edit clears redo", async () => {
    const s = newStore();
    const b = await brushP();
    s.transact("local", (tx) => tx.addOp(DEFAULT_LAYER_ID, strokeOp(b), { brush: b }));
    s.undo();
    expect(s.canRedo()).toBe(true);
    s.transact("local", (tx) => tx.updateLayer(DEFAULT_LAYER_ID, { name: "Base" }));
    expect(s.canRedo()).toBe(false);
  });

  it("only your own changes are undone: remote and migration changes are untouched", async () => {
    const mine = newStore();
    const theirs = new YDocStore(new Y.Doc());
    sync(mine.doc, theirs.doc);
    const b = await brushP();
    const remoteOp = strokeOp(b, {}, 9);
    theirs.transact("local", (tx) => tx.addOp(DEFAULT_LAYER_ID, remoteOp, { brush: b }));
    const myOp = strokeOp(b, {}, 1);
    mine.transact("local", (tx) => tx.addOp(DEFAULT_LAYER_ID, myOp, { brush: b }));
    // Their op arrives as a remote update after mine.
    Y.applyUpdate(
      mine.doc,
      Y.encodeStateAsUpdate(theirs.doc, Y.encodeStateVector(mine.doc)),
      "remote-peer",
    );
    expect(mine.ops(DEFAULT_LAYER_ID)).toHaveLength(2);
    expect(mine.undo()).toBe(true);
    expect(mine.ops(DEFAULT_LAYER_ID).map((o) => o.id)).toEqual([remoteOp.id]);
    expect(mine.undo()).toBe(false); // their op is not on my undo stack
  });

  it("caps the undo stack at the documented depth", () => {
    const s = newStore();
    for (let i = 0; i < UNDO_DEPTH + 25; i++)
      s.transact("local", (tx) => tx.updateLayer(DEFAULT_LAYER_ID, { opacity: (i % 255) / 255 }));
    let n = 0;
    while (s.undo()) n++;
    expect(n).toBe(UNDO_DEPTH);
  });
});

describe("transactions are all-or-nothing", () => {
  it("a validation error anywhere leaves the document untouched and runs the callback once", async () => {
    const s = newStore();
    const b = await brushP();
    const before = Y.encodeStateAsUpdate(s.doc);
    let calls = 0;
    expect(() =>
      s.transact("local", (tx) => {
        calls++;
        tx.addLayer({ name: "New", createdBy: USER });
        tx.addOp(DEFAULT_LAYER_ID, strokeOp(b), { brush: b });
        tx.addOp(DEFAULT_LAYER_ID, { ...strokeOp(b), color: -1 }); // invalid
      }),
    ).toThrow(DocValidationError);
    expect(calls).toBe(1);
    expect(Y.encodeStateAsUpdate(s.doc)).toEqual(before);
    expect(s.canUndo()).toBe(false);
  });

  it("validates references: unknown layer, deleted layer, duplicate op id, missing brush", async () => {
    const s = newStore();
    const b = await brushP();
    const op = strokeOp(b);
    expect(() => s.transact("local", (tx) => tx.addOp("nope", op, { brush: b }))).toThrow(
      /unknown layer/,
    );
    expect(() => s.transact("local", (tx) => tx.addOp(DEFAULT_LAYER_ID, op))).toThrow(
      /not interned/,
    );
    expect(() =>
      s.transact("local", (tx) =>
        tx.addOp(DEFAULT_LAYER_ID, op, { brush: { ...b, hash: "x".repeat(22) } }),
      ),
    ).toThrow(/does not match/);
    s.transact("local", (tx) => tx.addOp(DEFAULT_LAYER_ID, op, { brush: b }));
    expect(() => s.transact("local", (tx) => tx.addOp(DEFAULT_LAYER_ID, op))).toThrow(
      /already exists/,
    );
    s.transact("local", (tx) => tx.deleteLayer(DEFAULT_LAYER_ID));
    expect(() => s.transact("local", (tx) => tx.addOp(DEFAULT_LAYER_ID, strokeOp(b)))).toThrow(
      /deleted/,
    );
  });

  it("stored ops are immutable copies", async () => {
    const s = newStore();
    const b = await brushP();
    const op = strokeOp(b);
    s.transact("local", (tx) => tx.addOp(DEFAULT_LAYER_ID, op, { brush: b }));
    op.color = 0;
    const stored = s.ops(DEFAULT_LAYER_ID)[0] as typeof op;
    expect(stored.color).toBe(0x1a2b3c);
    expect(Object.isFrozen(stored)).toBe(true);
  });
});

describe("brush interning (R2-4)", () => {
  it("stores each distinct brush once; strokes reference it by hash; undo never removes it", async () => {
    const s = newStore();
    const b = await brushP();
    for (let i = 0; i < 50; i++)
      s.transact("local", (tx) =>
        tx.addOp(DEFAULT_LAYER_ID, strokeOp(b, { color: i }, i), { brush: b }),
      );
    expect(s.brushCount()).toBe(1);
    expect(s.brush(b.hash)).toEqual(b.params);
    expect("size" in s.ops(DEFAULT_LAYER_ID)[0]).toBe(false); // no settings copied into strokes
    while (s.undo());
    expect(s.ops(DEFAULT_LAYER_ID)).toHaveLength(0);
    expect(s.brushCount()).toBe(1);
    // After undoing everything, a stroke can reference the interned brush without re-sending it.
    s.transact("local", (tx) => tx.addOp(DEFAULT_LAYER_ID, strokeOp(b)));
  });
});

describe("layers", () => {
  it("add, rename, reorder, soft delete and undo", () => {
    const s = newStore();
    let a = "";
    s.transact("local", (tx) => (a = tx.addLayer({ name: "A", createdBy: USER })));
    s.transact("local", (tx) => tx.addLayer({ id: "top", name: "Top", createdBy: USER }));
    expect(s.layerIds()).toEqual([DEFAULT_LAYER_ID, a, "top"]);
    s.transact("local", (tx) => tx.moveLayer("top", 0));
    expect(s.layerIds()).toEqual(["top", DEFAULT_LAYER_ID, a]);
    s.transact("local", (tx) =>
      tx.updateLayer(a, { name: "Sky", visible: false, blend: "multiply" }),
    );
    expect(s.layer(a)).toMatchObject({ name: "Sky", visible: false, blend: "multiply" });
    s.transact("local", (tx) => tx.deleteLayer(a));
    expect(s.layerIds()).toEqual(["top", DEFAULT_LAYER_ID]);
    expect(s.layerIds({ includeDeleted: true })).toContain(a);
    s.undo();
    expect(s.layerIds()).toEqual(["top", DEFAULT_LAYER_ID, a]);
    s.undo();
    expect(s.layer(a)!.name).toBe("A");
    s.undo();
    expect(s.layerIds()).toEqual([DEFAULT_LAYER_ID, a, "top"]);
  });

  it("rejects invalid properties and unknown keys", () => {
    const s = newStore();
    expect(() =>
      s.transact("local", (tx) => tx.updateLayer(DEFAULT_LAYER_ID, { opacity: 2 })),
    ).toThrow(DocValidationError);
    expect(() =>
      s.transact("local", (tx) => tx.updateLayer(DEFAULT_LAYER_ID, { deleted: true } as never)),
    ).toThrow(/cannot set/);
    expect(() => s.transact("local", (tx) => tx.addLayer({ name: "", createdBy: USER }))).toThrow(
      DocValidationError,
    );
    expect(() => s.transact("local", (tx) => tx.moveLayer(DEFAULT_LAYER_ID, 5))).toThrow(
      /out of range/,
    );
  });

  it("limits live layers to 64; deleted layers free their slot", () => {
    const s = newStore();
    s.transact("local", (tx) => {
      for (let i = 1; i < 64; i++) tx.addLayer({ id: `l${i}`, name: `L${i}`, createdBy: USER });
    });
    expect(() =>
      s.transact("local", (tx) => tx.addLayer({ name: "65th", createdBy: USER })),
    ).toThrow(/at most 64/);
    s.transact("local", (tx) => tx.deleteLayer("l1"));
    s.transact("local", (tx) => tx.addLayer({ name: "64th again", createdBy: USER }));
    expect(s.layers()).toHaveLength(64);
  });

  it("normalizes duplicate ids from concurrent moves: first occurrence wins", () => {
    const a = newStore();
    a.transact("local", (tx) => tx.addLayer({ id: "B", name: "B", createdBy: USER }));
    a.transact("local", (tx) => tx.addLayer({ id: "C", name: "C", createdBy: USER }));
    const b = new YDocStore(new Y.Doc());
    sync(a.doc, b.doc);
    a.transact("local", (tx) => tx.moveLayer("C", 0)); // C B? -> [C, L1, B]
    b.transact("local", (tx) => tx.moveLayer("C", 1)); // [L1, C, B]
    sync(a.doc, b.doc);
    sync(b.doc, a.doc);
    expect(a.layerIds()).toEqual(b.layerIds());
    expect(new Set(a.layerIds()).size).toBe(a.layerIds().length);
    expect(a.layerIds().sort()).toEqual(["B", "C", DEFAULT_LAYER_ID].sort());
  });
});

describe("layer order normalization", () => {
  it("a duplicated id keeps its first position; missing ids are skipped", () => {
    const s = newStore();
    s.transact("local", (tx) => tx.addLayer({ id: "B", name: "B", createdBy: USER }));
    s.doc.transact(
      () => s.doc.getArray<string>("layerOrder").insert(0, ["B", "ghost"]),
      "remote-peer",
    );
    expect(s.doc.getArray("layerOrder").toArray()).toEqual(["B", "ghost", DEFAULT_LAYER_ID, "B"]);
    expect(s.layerIds()).toEqual(["B", DEFAULT_LAYER_ID]);
  });
});

describe("unknown-op preservation (exit criterion)", () => {
  it("records from a newer client survive local edits, undo, and an encode/decode round trip untouched", async () => {
    const s = newStore();
    const b = await brushP();
    const future = {
      v: 3,
      id: "FUTUREfuture0001",
      k: "sticker",
      by: "u9",
      t: 5,
      payload: new Uint8Array([1, 2, 3]),
      nested: { a: [1, "x"] },
    };
    const newer = { ...strokeOp(b), v: 2, pressureModel: "v2" };
    // A newer client wrote them (not through this client's validation).
    const other = new Y.Doc();
    sync(s.doc, other);
    const otherOps = (other.getMap("layers").get(DEFAULT_LAYER_ID) as Y.Map<unknown>).get(
      "ops",
    ) as Y.Array<unknown>;
    other.transact(() => otherOps.push([future, newer]));
    sync(other, s.doc, "remote-peer");

    expect(s.ops(DEFAULT_LAYER_ID)).toHaveLength(2);
    expect(s.audit()).toEqual({ known: 0, unknown: 2, invalid: [] });

    // Local work around them.
    s.transact("local", (tx) => tx.addOp(DEFAULT_LAYER_ID, strokeOp(b), { brush: b }));
    s.transact("local", (tx) => tx.addLayer({ name: "Over", createdBy: USER }));
    s.undo();
    s.undo();
    s.transact("local", (tx) => tx.updateLayer(DEFAULT_LAYER_ID, { name: "Renamed" }));

    // Reload from the encoded state (what IndexedDB stores).
    const reloaded = new YDocStore(new Y.Doc());
    Y.applyUpdate(reloaded.doc, Y.encodeStateAsUpdate(s.doc));
    const ops = reloaded.ops(DEFAULT_LAYER_ID);
    expect(ops).toEqual([future, newer]);
    expect((ops[0] as { payload: Uint8Array }).payload).toBeInstanceOf(Uint8Array);
    expect(reloaded.layer(DEFAULT_LAYER_ID)!.name).toBe("Renamed");
  });

  it("invalid records claiming a known kind are quarantined: kept and reported, never deleted", async () => {
    const s = newStore();
    const b = await brushP();
    const broken = { ...strokeOp(b), color: "red" };
    const ops = (s.doc.getMap("layers").get(DEFAULT_LAYER_ID) as Y.Map<unknown>).get(
      "ops",
    ) as Y.Array<unknown>;
    s.doc.transact(() => ops.push([broken]), "remote-peer");
    const audit = s.audit();
    expect(audit.invalid).toHaveLength(1);
    expect(audit.invalid[0]).toMatchObject({
      layerId: DEFAULT_LAYER_ID,
      index: 0,
      id: broken.id,
      cls: "invalid",
    });
    expect(s.ops(DEFAULT_LAYER_ID)).toHaveLength(1);
  });

  it("a document from a newer schema opens read-only", () => {
    const s = newStore();
    s.doc.transact(() => s.doc.getMap("meta").set("schemaVersion", 2), "remote-peer");
    expect(s.readOnly).toBe(true);
    expect(() =>
      s.transact("local", (tx) => tx.updateLayer(DEFAULT_LAYER_ID, { name: "x" })),
    ).toThrow(DocReadOnlyError);
    expect(s.undo()).toBe(false);
  });
});

describe("reload and events", () => {
  it("restores the full document from its encoded state; the undo stack is not persisted", async () => {
    const s = newStore();
    const b = await brushP();
    s.transact("local", (tx) => tx.addOp(DEFAULT_LAYER_ID, strokeOp(b), { brush: b }));
    s.transact("local", (tx) => tx.addLayer({ id: "Ink", name: "Ink", createdBy: USER }));
    const reloaded = new YDocStore(new Y.Doc());
    Y.applyUpdate(reloaded.doc, Y.encodeStateAsUpdate(s.doc));
    expect(reloaded.meta).toEqual(s.meta);
    expect(reloaded.layers()).toEqual(s.layers());
    expect(reloaded.ops(DEFAULT_LAYER_ID)).toEqual(s.ops(DEFAULT_LAYER_ID));
    expect(reloaded.brush(b.hash)).toEqual(b.params);
    expect(reloaded.canUndo()).toBe(false);
    expect(reloaded.hasArtwork()).toBe(true);
  });

  it("emits opsChanged / layersChanged / metaChanged with the local flag", async () => {
    const s = newStore();
    const b = await brushP();
    const seen: string[] = [];
    s.on("opsChanged", (e) => seen.push(`ops:${e.type === "opsChanged" && e.layerId}:${e.local}`));
    s.on("layersChanged", (e) => seen.push(`layers:${e.local}`));
    const off = s.on("metaChanged", (e) => seen.push(`meta:${e.local}`));
    s.transact("local", (tx) => tx.addOp(DEFAULT_LAYER_ID, strokeOp(b), { brush: b }));
    s.undo();
    s.transact("local", (tx) => tx.updateLayer(DEFAULT_LAYER_ID, { name: "N" }));
    s.doc.transact(() => s.doc.getMap("meta").set("width", 4096), "remote-peer");
    off();
    s.doc.transact(() => s.doc.getMap("meta").set("width", 1024), "remote-peer");
    expect(seen).toEqual([
      `ops:${DEFAULT_LAYER_ID}:true`,
      `ops:${DEFAULT_LAYER_ID}:true`,
      "layers:true",
      "meta:false",
    ]);
  });
});

describe("history events", () => {
  it("say the first stroke can be undone (Yjs records the step after the change events)", async () => {
    const s = newStore();
    const b = await brushP();
    const atOps: boolean[] = [];
    const atHistory: boolean[] = [];
    s.on("opsChanged", () => atOps.push(s.canUndo()));
    s.on("historyChanged", () => atHistory.push(s.canUndo()));
    s.transact("local", (tx) => tx.addOp(DEFAULT_LAYER_ID, strokeOp(b, {}, 1), { brush: b }));
    expect(atOps).toEqual([false]); // why the Undo button used to stay off after a first stroke
    expect(atHistory.at(-1)).toBe(true);
    s.undo();
    expect(atHistory.at(-1)).toBe(false);
    s.redo();
    expect(atHistory.at(-1)).toBe(true);
  });
});
