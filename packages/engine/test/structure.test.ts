import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createInspectionDoc, inspectDocument, inspectDocumentState } from "../src/doc/structure";
import { newStore } from "./fixtures/doc";

function layer(store = newStore()) {
  return { store, map: store.doc.getMap<Y.Map<unknown>>("layers").get(store.layerIds()[0])! };
}

describe("document structure (C2-A)", () => {
  it.each(["deleted-array", "overwritten-ops", "overwritten-layer", "removed-layer"] as const)(
    "preserves unknown history in %s even when no unknown operations are live",
    (kind) => {
      const store = newStore(new Y.Doc({ gc: false }));
      const layers = store.doc.getMap<Y.Map<unknown>>("layers");
      const id = store.layerIds()[0];
      const map = layers.get(id)!;
      const ops = map.get("ops") as Y.Array<unknown>;
      ops.push([{ id: "AAAAAAAAAAAAAAAA", k: "future", v: 2, data: "keep history" }]);
      if (kind === "deleted-array") ops.delete(0);
      else if (kind === "overwritten-ops") map.set("ops", new Y.Array());
      else if (kind === "overwritten-layer") {
        const replacement = new Y.Map<unknown>();
        for (const [key, value] of map) if (key !== "ops") replacement.set(key, value);
        replacement.set("ops", new Y.Array());
        layers.set(id, replacement);
      } else {
        layers.delete(id);
        store.doc.getArray("layerOrder").delete(0, store.doc.getArray("layerOrder").length);
      }
      const before = store.encodeDiff();
      expect(inspectDocument(store.doc)).toMatchObject({
        status: "valid",
        unknownOperations: 0,
        historyUnassessable: true,
        emptyCleanup: "preserve",
      });
      expect(inspectDocumentState(before)).toMatchObject({
        status: "valid",
        historyUnassessable: true,
        emptyCleanup: "preserve",
      });
      expect(store.encodeDiff()).toEqual(before);
    },
  );

  it("conservatively preserves known-looking overwrite and GC history too", () => {
    const store = newStore(); // Browser-style gc:true: old values may already be unavailable.
    const map = store.doc.getMap<Y.Map<unknown>>("layers").get(store.layerIds()[0])!;
    expect(inspectDocument(store.doc)).toMatchObject({
      historyUnassessable: false,
      emptyCleanup: "empty",
    });
    map.set("name", "Renamed");
    expect(inspectDocumentState(store.encodeDiff())).toMatchObject({
      status: "valid",
      historyUnassessable: true,
      emptyCleanup: "preserve",
    });
  });

  it("accepts existing valid documents without changing their encoded state", () => {
    const store = newStore();
    const before = store.encodeDiff();
    expect(inspectDocument(store.doc)).toMatchObject({ status: "valid", layers: 1 });
    expect(store.encodeDiff()).toEqual(before);
    expect(inspectDocumentState(before)).toMatchObject({ status: "valid", layers: 1 });
  });

  it("allows a genuinely empty bootstrap only when requested", () => {
    const doc = createInspectionDoc();
    expect(inspectDocument(doc).status).toBe("invalid");
    expect(inspectDocument(doc, { allowEmpty: true }).status).toBe("valid");
    doc.destroy();
  });

  it("preserves duplicate order ids, missing references and unordered valid maps", () => {
    const store = newStore();
    const id = store.layerIds()[0];
    store.doc.getArray("layerOrder").push([id, "missing"]);
    expect(inspectDocument(store.doc)).toMatchObject({
      status: "valid",
      layers: 1,
      missingReferences: 1,
    });
    store.doc.getArray("layerOrder").delete(0, 3);
    expect(inspectDocument(store.doc)).toMatchObject({ status: "valid", layers: 0 });
    expect(store.doc.getMap("layers").size).toBe(1);
  });

  it.each([1, "layer", null, {}, []])("refuses non-map layer values (%j)", (value) => {
    const store = newStore();
    store.doc.getMap("layers").set(store.layerIds()[0], value);
    expect(inspectDocument(store.doc).status).toBe("invalid");
  });

  it.each([
    "name",
    "visible",
    "opacity",
    "blend",
    "locked",
    "alphaLocked",
    "deleted",
    "createdBy",
    "createdAt",
    "ops",
  ])("requires layer.%s even on deleted or unordered layers", (key) => {
    const { store, map } = layer();
    map.set("deleted", true);
    store.doc.getArray("layerOrder").delete(0);
    map.delete(key);
    expect(inspectDocument(store.doc).status).toBe("invalid");
  });

  it.each([false, {}, new Y.Map()])("requires a Y.Array for ops (%j)", (value) => {
    const { store, map } = layer();
    map.set("ops", value);
    expect(inspectDocument(store.doc).status).toBe("invalid");
  });

  it("refuses invalid known operations and nested shared types", () => {
    const { store, map } = layer();
    const ops = map.get("ops") as Y.Array<unknown>;
    ops.push([{ id: "AAAAAAAAAAAAAAAA", k: "stroke", v: 1 }]);
    expect(inspectDocument(store.doc).issue?.code).toBe("INVALID_OPERATION");
    ops.delete(0);
    ops.push([new Y.Map()]);
    expect(inspectDocument(store.doc).status).toBe("invalid");
  });

  it("preserves opaque forward-compatible operations and missing asset references", () => {
    const { store, map } = layer();
    const ops = map.get("ops") as Y.Array<unknown>;
    ops.push([{ id: "AAAAAAAAAAAAAAAA", k: "future", v: 2, data: ["kept"] }]);
    expect(inspectDocument(store.doc)).toMatchObject({
      status: "valid",
      unknownOperations: 1,
      emptyCleanup: "preserve",
    });
    expect(ops.get(0)).toMatchObject({ data: ["kept"] });
    ops.push([
      {
        id: "BBBBBBBBBBBBBBBB",
        k: "raster",
        v: 1,
        by: "u1",
        t: 0,
        bbox: [0, 0, 1, 1],
        place: { patch: "a".repeat(64), at: [0, 0] },
      },
    ]);
    expect(inspectDocument(store.doc)).toMatchObject({ status: "valid", missingReferences: 1 });
  });

  it("distinguishes readable empty canvases from unresolved histories without rewriting", () => {
    const store = newStore();
    expect(inspectDocument(store.doc)).toMatchObject({ status: "valid", emptyCleanup: "empty" });
    const base = store.encodeDiff();
    const sv = store.encodeStateVector();
    const order = store.doc.getArray("layerOrder");
    order.push([store.layerIds()[0]]);
    const dependency = store.encodeDiff(sv);
    const afterDependency = store.encodeStateVector();
    order.push([store.layerIds()[0]]);
    const dependent = store.encodeDiff(afterDependency);
    const doc = createInspectionDoc();
    try {
      Y.applyUpdate(doc, base);
      Y.applyUpdate(doc, dependent);
      const before = Y.encodeStateAsUpdate(doc);
      expect(inspectDocument(doc)).toMatchObject({
        status: "valid",
        pending: true,
        emptyCleanup: "preserve",
      });
      expect(Y.encodeStateAsUpdate(doc)).toEqual(before);
      Y.applyUpdate(doc, dependency);
      expect(inspectDocument(doc)).toMatchObject({
        status: "valid",
        pending: false,
        emptyCleanup: "empty",
      });
    } finally {
      doc.destroy();
    }
  });

  it.each(["constructor", "toString", "__proto__"])(
    "rejects undeclared prototype-name layer property %s",
    (key) => {
      const { store, map } = layer();
      map.set(key, "not a layer field");
      expect(inspectDocument(store.doc).status).toBe("invalid");
    },
  );

  it("distinguishes newer schemas and invalid encoding without rewriting either", () => {
    const store = newStore();
    store.doc.getMap("meta").set("schemaVersion", 2);
    const before = store.encodeDiff();
    expect(inspectDocumentState(before).status).toBe("unsupported");
    expect(store.encodeDiff()).toEqual(before);
    expect(inspectDocumentState(new Uint8Array([255])).status).toBe("invalid");
  });

  it("rejects undeclared roots and wrong root containers", () => {
    const store = newStore();
    store.doc.getMap("extra").set("data", 1);
    expect(inspectDocument(store.doc).issue?.code).toBe("UNKNOWN_ROOT");
    const doc = new Y.Doc();
    doc.getArray("meta").push([1]);
    expect(inspectDocumentState(Y.encodeStateAsUpdate(doc)).status).toBe("invalid");
    doc.destroy();
  });

  it("counts valid grandfathered layers without imposing a plan limit", () => {
    const base = newStore();
    for (let i = 1; i < 63; i++) {
      base.transact("local", (tx) => {
        tx.addLayer({ name: "L", createdBy: "u1" });
      });
    }
    const copies = Array.from({ length: 2 }, () => {
      const doc = createInspectionDoc();
      Y.applyUpdate(doc, base.encodeDiff());
      return newStore(doc);
    });
    for (const copy of copies) {
      copy.transact("local", (tx) => {
        tx.addLayer({ name: "L", createdBy: "u1" });
      });
      Y.applyUpdate(base.doc, copy.encodeDiff());
      copy.destroy();
    }
    expect(inspectDocument(base.doc)).toMatchObject({ status: "valid", layers: 65 });
  });

  it("honors injected traversal budgets without assigning production defaults", () => {
    const { store, map } = layer();
    (map.get("ops") as Y.Array<unknown>).push([
      { id: "AAAAAAAAAAAAAAAA", k: "future", v: 2, data: { nested: ["kept"] } },
    ]);
    for (const limits of [{ nodes: 1 }, { depth: 0 }, { stringChars: 1 }, { operations: 0 }]) {
      expect(inspectDocument(store.doc, { limits }).status).toBe("budget");
    }
    expect(inspectDocument(store.doc).status).toBe("valid");
    (map.get("ops") as Y.Array<unknown>).push([
      { id: "BBBBBBBBBBBBBBBB", k: "future", v: 2, bytes: new Uint8Array(16) },
    ]);
    expect(inspectDocument(store.doc, { limits: { binaryBytes: 1 } }).status).toBe("budget");
  });
});
