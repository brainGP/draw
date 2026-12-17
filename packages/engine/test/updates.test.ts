import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { mergeDocumentUpdates } from "../src/doc/updates";
import { mulberry32 } from "../src/core/prng";

describe("lossless balanced update merging", () => {
  it("preserves empty and single-update behavior", () => {
    expect(mergeDocumentUpdates([])).toEqual(Y.mergeUpdates([]));
    const doc = new Y.Doc();
    doc.getMap("m").set("k", 1);
    const bytes = Y.encodeStateAsUpdate(doc);
    expect(mergeDocumentUpdates([bytes])).toBe(bytes);
    doc.destroy();
  });

  it.each([65, 257, 5001])(
    "preserves deleted, overwritten and opaque history over %i updates",
    (count) => {
      const doc = new Y.Doc({ gc: false });
      const updates: Uint8Array[] = [];
      doc.on("update", (u) => updates.push(u));
      const map = doc.getMap("m");
      for (let i = 0; i < count; i++) {
        map.set("future", { k: "future", v: 2, data: new Uint8Array([i % 256]) });
        if (i % 7 === 0) map.delete("future");
      }
      expect(mergeDocumentUpdates(updates)).toEqual(Y.mergeUpdates(updates));
      doc.destroy();
    },
  );

  it("preserves pending dependencies, delete sets and duplicate/reversed deliveries", () => {
    for (let seed = 1; seed <= 10; seed++) {
      const rand = mulberry32(seed);
      const docs = [new Y.Doc({ gc: false }), new Y.Doc({ gc: false })];
      const updates: Uint8Array[] = [];
      for (const d of docs) d.on("update", (u) => updates.push(u));
      for (let i = 0; i < 150; i++) {
        const d = docs[i % 2];
        d.getArray("a").push([{ v: 2, kind: "future", n: i }]);
        if (i % 4 === 0) d.getArray("a").delete(0);
      }
      const selected = updates.filter(() => rand() > 0.1).reverse();
      selected.push(...selected.slice(0, 40));
      const expected = Y.mergeUpdates(selected),
        actual = mergeDocumentUpdates(selected);
      expect(actual).toEqual(expected);
      const a = new Y.Doc({ gc: false }),
        b = new Y.Doc({ gc: false });
      Y.applyUpdate(a, actual);
      Y.applyUpdate(b, expected);
      expect(Y.encodeStateAsUpdate(a)).toEqual(Y.encodeStateAsUpdate(b));
      const rest = Y.mergeUpdates(updates);
      Y.applyUpdate(a, rest);
      Y.applyUpdate(b, rest);
      expect(a.toJSON()).toEqual(b.toJSON());
      a.destroy();
      b.destroy();
      docs.forEach((d) => d.destroy());
    }
  });
});
