import { describe, expect, it, vi } from "vitest";
import { createDocStore } from "../src/doc/store";
import { newStore } from "./fixtures/doc";

describe("store-owned Yjs subscriptions", () => {
  it("unobserves the exact shallow/deep callbacks for every destroyed wrapper", () => {
    const seed = newStore();
    const doc = seed.doc;
    seed.destroy();
    const meta = doc.getMap("meta"),
      order = doc.getArray("layerOrder"),
      layers = doc.getMap("layers");
    const observations = [
      vi.spyOn(meta, "observe"),
      vi.spyOn(order, "observe"),
      vi.spyOn(layers, "observeDeep"),
    ];
    const removals = [
      vi.spyOn(meta, "unobserve"),
      vi.spyOn(order, "unobserve"),
      vi.spyOn(layers, "unobserveDeep"),
    ];
    for (let i = 0; i < 100; i++) {
      const store = createDocStore(doc);
      store.destroy();
    }
    for (let i = 0; i < observations.length; i++)
      expect(removals[i].mock.calls).toEqual(observations[i].mock.calls);
    for (const removal of removals) expect(removal).toHaveBeenCalledTimes(100);
    doc.destroy();
  });

  it("releases owned update listeners, leaves other wrappers and shared artwork alive", () => {
    const seed = newStore();
    const doc = seed.doc;
    seed.destroy();
    const retired = createDocStore(doc),
      active = createDocStore(doc);
    const retiredUpdate = vi.fn(),
      activeMeta = vi.fn(),
      external = vi.fn(),
      destroyed = vi.fn();
    const off = retired.onUpdate(retiredUpdate);
    active.on("metaChanged", activeMeta);
    doc.getMap("meta").observe(external);
    doc.on("destroy", destroyed);
    const before = active.encodeDiff();
    retired.destroy();
    retired.destroy();
    off();
    expect(active.encodeDiff()).toEqual(before);
    doc.getMap("meta").set("width", 1000);
    expect(retiredUpdate).not.toHaveBeenCalled();
    expect(activeMeta).toHaveBeenCalledOnce();
    expect(external).toHaveBeenCalledOnce();
    expect(destroyed).not.toHaveBeenCalled();
    expect(active.meta!.width).toBe(1000);
    active.destroy();
    doc.destroy();
  });
});
