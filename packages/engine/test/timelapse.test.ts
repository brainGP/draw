import { describe, expect, it } from "vitest";
import { planTimelapse, TimelapseDoc, timelapseSeconds } from "../src/replay/timelapse";
import { DEFAULT_LAYER_ID } from "../src/doc/store";
import { brushP, newStore, strokeOp } from "./fixtures/doc";

const T0 = 1_797_000_000_000;
const ADA = "665f000000000000000000a1";
const BO = "665f000000000000000000b2";

async function drawn(times: { t: number; by: string; layer?: string }[]) {
  const store = newStore();
  const brush = await brushP();
  let second: string | null = null;
  store.transact("local", (tx) => {
    for (const x of times) {
      let layerId = DEFAULT_LAYER_ID;
      if (x.layer === "top") {
        second ??= tx.addLayer({ name: "Top", createdBy: ADA });
        layerId = second;
      }
      tx.addOp(layerId, strokeOp(brush, { t: x.t, by: x.by }), { brush });
    }
  });
  return store;
}

describe("timelapse length", () => {
  it("grows with drawing time, between the bounds", () => {
    expect(timelapseSeconds(0)).toBe(6);
    expect(timelapseSeconds(60_000)).toBeCloseTo(12);
    expect(timelapseSeconds(3 * 60_000)).toBeCloseTo(4 + 8 * Math.sqrt(3));
    expect(timelapseSeconds(60 * 60_000)).toBe(30);
  });
});

describe("planTimelapse", () => {
  it("keeps the drawing order, cuts long pauses, and fits the length to the drawing time", async () => {
    // Ada draws 3 strokes a second apart, then 10 minutes of nothing, then Bo draws 2.
    const store = await drawn([
      { t: T0, by: ADA },
      { t: T0 + 1000, by: ADA },
      { t: T0 + 2000, by: ADA },
      { t: T0 + 602_000, by: BO },
      { t: T0 + 603_000, by: BO },
    ]);
    const plan = planTimelapse(store, { fps: 30 });
    // 1 + 1 + 6 (the pause, capped) + 1 seconds of drawing.
    expect(plan.activeMs).toBe(9000);
    expect(plan.events.map((e) => e.by)).toEqual([ADA, ADA, ADA, BO, BO]);
    const frames = plan.events.map((e) => e.frame);
    expect([...frames].sort((a, b) => a - b)).toEqual(frames);
    expect(frames[0]).toBe(15); // after half a second of blank paper
    const draw = Math.round(timelapseSeconds(9000) * 30);
    expect(plan.holdFrom).toBe(15 + draw);
    expect(frames[4]).toBe(plan.holdFrom - 1); // the last op lands on the last drawing frame
    expect(plan.frames).toBe(plan.holdFrom + 75);
    expect(plan.turns).toEqual([
      { by: ADA, fromFrame: frames[0], toFrame: frames[2] },
      { by: BO, fromFrame: frames[3], toFrame: frames[4] },
    ]);
  });

  it("goes by time across layers, and an op stamped too early waits for the one before it on its layer", async () => {
    const store = await drawn([
      { t: T0 + 5000, by: ADA },
      { t: T0 + 1000, by: ADA }, // behind the op before it on this layer
      { t: T0 + 2000, by: BO, layer: "top" },
    ]);
    const plan = planTimelapse(store);
    expect(plan.events.map((e) => e.op.t)).toEqual([T0 + 2000, T0 + 5000, T0 + 1000]);
    // The late-stamped op shows right after the one before it (no time gap between them).
    expect(plan.events[2].frame - plan.events[1].frame).toBeLessThanOrEqual(
      Math.ceil(plan.frames * 0.15),
    );
  });

  it("spreads ops made in the same instant over several frames", async () => {
    const store = await drawn(Array.from({ length: 10 }, () => ({ t: T0, by: ADA })));
    const plan = planTimelapse(store, { fps: 30 });
    const frames = new Set(plan.events.map((e) => e.frame));
    expect(frames.size).toBe(10);
  });

  it("an empty canvas still makes a short clip of blank paper", () => {
    const plan = planTimelapse(newStore());
    expect(plan.events).toEqual([]);
    expect(plan.frames).toBeGreaterThan(0);
  });
});

describe("TimelapseDoc", () => {
  it("starts empty with the same layers and settings, and ends as the canvas", async () => {
    const store = await drawn([
      { t: T0, by: ADA },
      { t: T0 + 1000, by: BO, layer: "top" },
      { t: T0 + 2000, by: ADA },
    ]);
    const plan = planTimelapse(store);
    const replay = new TimelapseDoc(store, plan);
    expect(replay.store.meta).toEqual(store.meta);
    expect(replay.store.layers().map((l) => l.name)).toEqual(store.layers().map((l) => l.name));
    expect(replay.store.layers().every((l) => l.opCount === 0)).toBe(true);
    // The source is untouched.
    expect(store.layers().reduce((s, l) => s + l.opCount, 0)).toBe(3);

    expect(replay.advanceTo(plan.events[0].frame)).toBe(1);
    expect(replay.advanceTo(plan.events[0].frame)).toBe(0);
    expect(replay.advanceTo(plan.frames)).toBe(2);
    expect(replay.done).toBe(true);
    for (const id of store.layerIds()) {
      expect(replay.store.ops(id).map((o) => o.id)).toEqual(store.ops(id).map((o) => o.id));
    }
    expect(
      replay.store.brush((store.ops(DEFAULT_LAYER_ID)[0] as { brush: string }).brush),
    ).toBeDefined();
    expect(replay.store.audit().invalid).toEqual([]);
    replay.destroy();
  });
});
