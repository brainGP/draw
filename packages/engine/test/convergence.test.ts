import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { mulberry32 } from "../src/core/prng";
import { DEFAULT_LAYER_ID, YDocStore } from "../src/doc/store";
import { inspectDocument } from "../src/doc/structure";
import { brushP, newStore, strokeOp, USER } from "./fixtures/doc";

/**
 * Convergence (plan §6): several replicas apply random local edits (ops, undo, layer changes)
 * and exchange updates in random order and batching. All must reach the same state and the
 * same render plan (ordered visible layers with their op ids). Property-style loop over seeds,
 * no extra dependency.
 */
async function runScenario(seed: number) {
  const rnd = mulberry32(seed);
  const pick = <T>(xs: T[]) => xs[Math.floor(rnd() * xs.length)];
  const b = await brushP();
  const origin = newStore();
  const replicas = [origin, new YDocStore(new Y.Doc()), new YDocStore(new Y.Doc())];
  const init = Y.encodeStateAsUpdate(origin.doc);
  for (const r of replicas.slice(1)) Y.applyUpdate(r.doc, init, "remote");
  const outbox: Uint8Array[][] = replicas.map(() => []);
  replicas.forEach((r, i) =>
    r.doc.on("update", (u: Uint8Array, o: unknown) => {
      if (o !== "remote") outbox[i].push(u);
    }),
  );

  for (let step = 0; step < 60; step++) {
    const i = Math.floor(rnd() * replicas.length);
    const r = replicas[i];
    const layers = r.layerIds();
    const roll = rnd();
    try {
      if (roll < 0.45 && layers.length) {
        r.transact("local", (tx) =>
          tx.addOp(pick(layers), strokeOp(b, {}, Math.floor(rnd() * 1e6)), { brush: b }),
        );
      } else if (roll < 0.55) {
        r.transact("local", (tx) => tx.addLayer({ name: `L${step}`, createdBy: USER }));
      } else if (roll < 0.65 && layers.length > 1) {
        r.transact("local", (tx) => tx.moveLayer(pick(layers), Math.floor(rnd() * layers.length)));
      } else if (roll < 0.72 && layers.length > 1) {
        r.transact("local", (tx) => tx.deleteLayer(pick(layers)));
      } else if (roll < 0.8 && layers.length) {
        r.transact("local", (tx) =>
          tx.updateLayer(pick(layers), { opacity: Math.round(rnd() * 255) / 255 }),
        );
      } else if (roll < 0.9) {
        r.undo();
      } else {
        r.redo();
      }
    } catch {
      // A move index can be stale after concurrent changes; that edit is simply skipped.
    }
    // Random partial delivery between random pairs.
    if (rnd() < 0.5) {
      const from = Math.floor(rnd() * replicas.length);
      const to = (from + 1 + Math.floor(rnd() * (replicas.length - 1))) % replicas.length;
      const batch = outbox[from].splice(0, Math.ceil(rnd() * outbox[from].length));
      for (const u of rnd() < 0.5 ? batch : batch.reverse())
        Y.applyUpdate(replicas[to].doc, u, "remote");
    }
  }
  // Full exchange.
  for (const a of replicas)
    for (const c of replicas)
      if (a !== c) Y.applyUpdate(c.doc, Y.encodeStateAsUpdate(a.doc), "remote");

  const plan = (r: YDocStore) =>
    r.layers().map((l) => ({ ...l, ops: r.ops(l.id).map((o) => o.id) }));
  const first = plan(replicas[0]);
  for (const r of replicas) {
    expect(inspectDocument(r.doc)).toMatchObject({ status: "valid", layers: r.layerIds().length });
  }
  for (const r of replicas.slice(1)) {
    expect(plan(r)).toEqual(first);
    expect(r.doc.toJSON()).toEqual(replicas[0].doc.toJSON());
  }
  return first;
}

describe("convergence across replicas", () => {
  it("random interleavings of ops, undo/redo and layer edits converge (25 seeds)", async () => {
    let nonTrivial = 0;
    for (let seed = 1; seed <= 25; seed++) {
      const plan = await runScenario(seed);
      if (plan.reduce((n, l) => n + l.ops.length, 0) > 3) nonTrivial++;
    }
    expect(nonTrivial).toBeGreaterThan(15); // the scenarios actually exercised drawing
    expect(DEFAULT_LAYER_ID).toBe("L1");
  });
});
