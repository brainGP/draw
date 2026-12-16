import { describe, expect, it } from "vitest";
import { YDocStore } from "../src/doc/store";
import { inspectDocument } from "../src/doc/structure";

function makeStore() {
  const s = new YDocStore();
  s.initialize(
    { width: 100, height: 80, background: { color: 0xffffff, transparent: false }, createdAt: 0 },
    { name: "Layer 1", createdBy: "u1" },
  );
  return s;
}

describe("YDocStore sync helpers (rooms)", () => {
  it("keeps required fields when undo cannot restore a concurrent map value", () => {
    const a = makeStore();
    a.doc.clientID = 10;
    const b = new YDocStore();
    b.applyRemoteUpdate(a.encodeDiff());
    b.doc.clientID = 20;
    const layer = a.layerIds()[0];
    a.transact("local", (tx) => tx.updateLayer(layer, { visible: true }));
    b.transact("local", (tx) => tx.updateLayer(layer, { visible: false }));
    b.applyRemoteUpdate(a.encodeDiff(b.encodeStateVector()));
    expect(b.layer(layer)?.visible).toBe(false);
    b.undo();
    expect(b.layer(layer)?.visible).toBe(false);
    expect(inspectDocument(b.doc)).toMatchObject({ status: "valid", layers: 1 });
    a.applyRemoteUpdate(b.encodeDiff(a.encodeStateVector()));
    expect(a.layer(layer)).toEqual(b.layer(layer));
    // An uncontested property edit still restores its previous value normally.
    b.transact("local", (tx) => tx.updateLayer(layer, { visible: true }));
    expect(b.undo()).toBe(true);
    expect(b.layer(layer)?.visible).toBe(false);
  });

  it("two copies converge through diffs; remote changes stay out of undo", () => {
    const a = makeStore();
    const b = new YDocStore();
    b.applyRemoteUpdate(a.encodeDiff());
    expect(b.layers().map((l) => l.id)).toEqual(a.layers().map((l) => l.id));

    const sent: Uint8Array[] = [];
    const off = a.onUpdate((u, remote) => {
      if (!remote) sent.push(u);
    });
    const layer = a.layers()[0].id;
    a.transact("local", (tx) => tx.updateLayer(layer, { name: "Sky" }));
    off();
    expect(sent).toHaveLength(1);
    for (const u of sent) b.applyRemoteUpdate(u);
    expect(b.layers()[0].name).toBe("Sky");
    // B didn't make that change: nothing to undo on B.
    expect(b.canUndo()).toBe(false);

    // Only what's missing travels.
    const missing = a.encodeDiff(b.encodeStateVector());
    expect(missing.byteLength).toBeLessThan(a.encodeDiff().byteLength);
  });

  it("marks echoes of remote updates as remote", () => {
    const a = makeStore();
    const b = new YDocStore();
    const seen: boolean[] = [];
    b.onUpdate((_u, remote) => seen.push(remote));
    b.applyRemoteUpdate(a.encodeDiff());
    expect(seen.every(Boolean)).toBe(true);
  });
});
