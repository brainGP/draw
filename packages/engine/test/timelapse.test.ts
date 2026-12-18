import { describe, expect, it } from "vitest";
import {
  planTimelapse,
  TimelapseDoc,
  timelapseSeconds,
  type TimelapseLive,
} from "../src/replay/timelapse";
import { DEFAULT_LAYER_ID, type PreparedBrush } from "../src/doc/store";
import { newId } from "../src/core/id";
import { encodeSamples } from "../src/stroke/smp1";
import type { DabList } from "../src/brush/dabs";
import { generateDabs } from "../src/brush/dabs";
import { decodeSamples } from "../src/stroke/smp1";
import { brushP, newStore, strokeOp } from "./fixtures/doc";
import { trace } from "./fixtures/traces";

const T0 = 1_797_000_000_000;
const ADA = "665f000000000000000000a1";
const BO = "665f000000000000000000b2";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** A stroke that took `ms` to draw (n samples, evenly timed) and ended at `t`. */
function timed(brush: PreparedBrush, t: number, ms: number, by = ADA, n = 101, seed = 1) {
  const pts = trace(n, { pressure: true, time: true, seed }).map((p, i) => ({
    ...p,
    t: 1000 + (i * ms) / (n - 1),
  }));
  return strokeOp(
    brush,
    { t, by, samples: encodeSamples(pts, { pressure: true, time: true }) },
    seed,
  );
}

class FakeLive implements TimelapseLive {
  calls: string[] = [];
  dabs: DabList | null = null;
  counts: number[] = [];
  beginLiveStroke(layerId: string, _b: unknown, _c: number, dabs: DabList) {
    this.calls.push(`begin ${layerId}`);
    this.dabs = dabs;
  }
  liveDabsAdded() {
    this.counts.push(this.dabs!.n);
  }
  commitLiveStroke(ids: readonly string[]) {
    this.calls.push(`commit ${ids.join(",")}`);
  }
  cancelLiveStroke() {
    this.calls.push("cancel");
  }
}

describe("timelapse length", () => {
  it("grows with drawing time, between the bounds, never slower than real time", () => {
    expect(timelapseSeconds(0)).toBe(2);
    expect(timelapseSeconds(60_000)).toBeCloseTo(12);
    // Never slower than real time: 4 s of drawing plays in 4 s, not stretched to fill.
    expect(timelapseSeconds(4000)).toBe(4);
    expect(timelapseSeconds(60 * 60_000)).toBe(30);
  });
});

describe("planTimelapse", () => {
  it("draws each stroke over the time it took, and cuts the pauses between them short", async () => {
    const brush = await brushP();
    const store = newStore();
    // Ada draws for 2 s; 7 s later Bo draws for 1 s.
    const a = timed(brush, T0 + 2000, 2000, ADA);
    const b = timed(brush, T0 + 10_000, 1000, BO, 101, 2);
    store.transact("local", (tx) => {
      tx.addOp(DEFAULT_LAYER_ID, a, { brush });
      tx.addOp(DEFAULT_LAYER_ID, b, { brush });
    });
    const plan = planTimelapse(store, { fps: 30 });
    expect(plan.activeMs).toBeCloseTo(2000 + 1500 + 1000); // the 7 s pause counts 1.5 s
    const [A, B] = plan.actions;
    expect(A.kind).toBe("stroke");
    expect(A.startFrame).toBe(plan.drawFrom);
    const frames = Math.round(timelapseSeconds(4500) * 30);
    expect(plan.holdFrom).toBe(plan.drawFrom + frames);
    // Ada's stroke takes 2/4.5 of the drawing part, Bo's starts after the shortened pause.
    expect(A.endFrame - A.startFrame).toBe(Math.floor((2000 / 4500) * frames));
    expect(B.startFrame).toBe(plan.drawFrom + Math.floor((3500 / 4500) * frames));
    expect(B.endFrame).toBe(plan.holdFrom - 1);
    expect(plan.turns.map((t) => t.by)).toEqual([ADA, BO]);
  });

  it("keeps a long stroke's parts together, and draws an eraser's copies once", async () => {
    const brush = await brushP();
    const store = newStore();
    const first = timed(brush, T0 + 1000, 500);
    const second = { ...timed(brush, T0 + 1000, 500), id: newId(), cont: first.id };
    let top = "";
    const erase = timed(brush, T0 + 3000, 400, ADA, 101, 3);
    store.transact("local", (tx) => {
      top = tx.addLayer({ name: "Top", createdBy: ADA });
      tx.addOp(DEFAULT_LAYER_ID, first, { brush });
      tx.addOp(DEFAULT_LAYER_ID, second, { brush });
      tx.addOp(DEFAULT_LAYER_ID, erase, { brush });
      tx.addOp(top, { ...erase, id: newId() }, { brush });
    });
    const plan = planTimelapse(store);
    expect(plan.actions).toHaveLength(2);
    expect(plan.actions[0].ops.map((o) => o.id)).toEqual([first.id, second.id]);
    expect(plan.actions[1].copies.map((c) => c.layerId)).toEqual([top]);
    const replay = new TimelapseDoc(store, plan);
    replay.advanceTo(plan.frames);
    expect(replay.store.ops(top)).toHaveLength(1);
    expect(replay.store.ops(DEFAULT_LAYER_ID)).toHaveLength(3);
    replay.destroy();
  });

  it("leaves out an undone stroke, and plays a redone one exactly once", async () => {
    const brush = await brushP();
    const store = newStore();
    const a = timed(brush, T0 + 1000, 500, ADA, 101, 1);
    const b = timed(brush, T0 + 3000, 500, ADA, 101, 2);
    store.transact("local", (tx) => tx.addOp(DEFAULT_LAYER_ID, a, { brush }));
    store.transact("local", (tx) => tx.addOp(DEFAULT_LAYER_ID, b, { brush }));
    const ids = (plan: ReturnType<typeof planTimelapse>) =>
      plan.actions.flatMap((x) => x.ops.map((o) => String(o.id)));

    expect(store.undo()).toBe(true); // b is gone from the canvas
    expect(ids(planTimelapse(store))).toEqual([a.id]);
    let replay = new TimelapseDoc(store, planTimelapse(store));
    replay.advanceTo(Number.MAX_SAFE_INTEGER);
    expect(replay.store.ops(DEFAULT_LAYER_ID).map((o) => o.id)).toEqual([a.id]);
    replay.destroy();

    expect(store.redo()).toBe(true); // b is back, once, in its place in time
    const plan = planTimelapse(store);
    expect(ids(plan)).toEqual([a.id, b.id]);
    replay = new TimelapseDoc(store, plan);
    const live = new FakeLive();
    for (let f = 0; f <= plan.frames; f++) replay.advanceTo(f, live);
    expect(live.calls.filter((c) => c.startsWith("commit"))).toEqual([
      `commit ${a.id}`,
      `commit ${b.id}`,
    ]);
    expect(replay.store.ops(DEFAULT_LAYER_ID).map((o) => o.id)).toEqual(
      store.ops(DEFAULT_LAYER_ID).map((o) => o.id),
    );
    replay.destroy();
  });

  it("plays a break of hours or days as the same short pause as a minute's", async () => {
    const brush = await brushP();
    const plan = (gap: number) => {
      const store = newStore();
      // Ada draws three 2 s strokes, 1 s apart. After `gap`, Bo carries on with three more.
      store.transact("local", (tx) => {
        for (let i = 0; i < 3; i++) {
          const end = T0 + 3000 * (i + 1);
          tx.addOp(DEFAULT_LAYER_ID, timed(brush, end, 2000, ADA, 101, i + 1), { brush });
        }
        for (let i = 0; i < 3; i++) {
          const end = T0 + 9000 + gap + 3000 * (i + 1);
          tx.addOp(DEFAULT_LAYER_ID, timed(brush, end, 2000, BO, 101, i + 4), { brush });
        }
      });
      return planTimelapse(store, { fps: 30 });
    };
    const minute = plan(MINUTE);
    const nextDay = plan(DAY);
    const nextWeek = plan(7 * DAY);
    // 12 s of drawing, four 1 s pauses, and the break counted as 1.5 s.
    expect(nextDay.activeMs).toBeCloseTo(12_000 + 4000 + 1500);
    const frames = (p: ReturnType<typeof plan>) => p.actions.map((a) => [a.startFrame, a.endFrame]);
    for (const p of [nextDay, nextWeek]) {
      expect(p.frames).toBe(minute.frames);
      expect(frames(p)).toEqual(frames(minute));
    }
    // On screen the break is well under a second.
    expect(nextWeek.actions[3].startFrame - nextWeek.actions[2].endFrame).toBeLessThan(30);
    expect(nextWeek.turns.map((t) => t.by)).toEqual([ADA, BO]);
  });

  it("fits a long history drawn over many days into at most 30 s, with no long pauses", async () => {
    const brush = await brushP();
    const store = newStore();
    // 120 strokes of 5 s over about three weeks: a day off every 20 strokes, hours between
    // the others.
    let t = T0;
    store.transact("local", (tx) => {
      for (let i = 0; i < 120; i++) {
        t += (i % 20 === 0 ? DAY : ((i % 7) + 1) * HOUR) + 5000;
        tx.addOp(DEFAULT_LAYER_ID, timed(brush, t, 5000, i % 2 ? BO : ADA, 21, i + 1), {
          brush,
        });
      }
    });
    const plan = planTimelapse(store, { fps: 30 });
    expect(plan.actions).toHaveLength(120);
    expect(plan.activeMs).toBeCloseTo(120 * 5000 + 119 * 1500);
    // The drawing part is at the 30 s maximum; the whole video adds only the intro and hold.
    expect(plan.holdFrom - plan.drawFrom).toBe(30 * 30);
    expect(plan.frames).toBe(Math.round((0.5 + 30 + 2.5) * 30));
    // Every pause on screen is at most the capped 1.5 s (in frames, rounded up).
    const capFrames = Math.ceil(1500 / plan.msPerFrame) + 1;
    for (let k = 1; k < plan.actions.length; k++) {
      const gap = plan.actions[k].startFrame - plan.actions[k - 1].endFrame;
      expect(gap).toBeGreaterThanOrEqual(0);
      expect(gap).toBeLessThanOrEqual(capFrames);
    }
  });

  it("cuts short a pause inside a stroke, and still places it by when the pen went down", async () => {
    const brush = await brushP();
    const store = newStore();
    // Z: a 500 ms stroke that ends 500 ms before A's pen goes down.
    const z = timed(brush, T0 - 500, 500, ADA, 101, 9);
    // A: 101 samples 10 ms apart, but the pen rested on the screen for 20 s halfway through,
    // so it took 21 s from pen down (T0) to pen up.
    const pts = trace(101, { pressure: true, time: true, seed: 3 }).map((p, i) => ({
      ...p,
      t: 1000 + i * 10 + (i >= 50 ? 20_000 : 0),
    }));
    const a = strokeOp(
      brush,
      {
        t: T0 + 21_000,
        by: ADA,
        samples: encodeSamples(pts, { pressure: true, time: true }),
      },
      3,
    );
    store.transact("local", (tx) => {
      tx.addOp(DEFAULT_LAYER_ID, z, { brush });
      tx.addOp(DEFAULT_LAYER_ID, a, { brush });
    });
    const plan = planTimelapse(store, { fps: 30 });
    const A = plan.actions[1];
    expect(A.ops.map((o) => o.id)).toEqual([a.id]);
    // 99 steps of 10 ms, and the 20 s rest counted as 500 ms.
    expect(A.sampleMs![100]).toBeCloseTo(99 * 10 + 500);
    // The 500 ms between Z and A's pen going down is kept as it was.
    expect(A.at).toBeCloseTo(1000);
    expect(plan.activeMs).toBeCloseTo(500 + 500 + 1490);
    // Replayed live, it is drawn whole and committed.
    const replay = new TimelapseDoc(store, plan);
    const live = new FakeLive();
    for (let f = 0; f < plan.frames; f++) replay.advanceTo(f, live);
    expect(live.calls.filter((c) => c.startsWith("commit"))).toEqual([
      `commit ${z.id}`,
      `commit ${a.id}`,
    ]);
    replay.destroy();
  });

  it("spreads ops made in the same instant over the video", async () => {
    const brush = await brushP();
    const store = newStore();
    store.transact("local", (tx) => {
      for (let i = 0; i < 10; i++)
        tx.addOp(DEFAULT_LAYER_ID, strokeOp(brush, { t: T0 }), { brush });
    });
    const plan = planTimelapse(store, { fps: 30 });
    expect(plan.activeMs).toBe(0);
    expect(new Set(plan.actions.map((a) => a.endFrame)).size).toBe(10);
  });

  it("an empty canvas still makes a short clip of blank paper", () => {
    const plan = planTimelapse(newStore());
    expect(plan.actions).toEqual([]);
    expect(plan.frames).toBeGreaterThan(0);
  });
});

describe("TimelapseDoc", () => {
  it("draws a stroke along its path frame by frame, then commits it as the real op", async () => {
    const brush = await brushP();
    const store = newStore();
    const a = timed(brush, T0 + 3000, 3000);
    store.transact("local", (tx) => tx.addOp(DEFAULT_LAYER_ID, a, { brush }));
    const plan = planTimelapse(store, { fps: 30 });
    const replay = new TimelapseDoc(store, plan);
    expect(replay.store.layers().every((l) => l.opCount === 0)).toBe(true);
    const live = new FakeLive();
    const A = plan.actions[0];
    for (let f = 0; f < A.endFrame; f++) replay.advanceTo(f, live);
    // Still drawing: begun once, growing, nothing in the document yet.
    expect(live.calls).toEqual([`begin ${DEFAULT_LAYER_ID}`]);
    expect(live.counts.length).toBeGreaterThan(20);
    expect(live.counts.every((n, i) => i === 0 || n >= live.counts[i - 1])).toBe(true);
    expect(replay.store.ops(DEFAULT_LAYER_ID)).toHaveLength(0);
    // Halfway through its frames, about half of it is drawn.
    const all = generateDabs(brush.params, a.seed, decodeSamples(a.samples)).n;
    const mid = live.counts[Math.floor(live.counts.length / 2)];
    expect(mid / all).toBeGreaterThan(0.3);
    expect(mid / all).toBeLessThan(0.7);
    // It ends: every dab (exactly the replay's), committed, then the op itself.
    replay.advanceTo(A.endFrame, live);
    expect(live.counts[live.counts.length - 1]).toBe(all);
    expect(live.calls).toEqual([`begin ${DEFAULT_LAYER_ID}`, `commit ${a.id}`]);
    expect(replay.store.ops(DEFAULT_LAYER_ID).map((o) => o.id)).toEqual([a.id]);
    expect(replay.done).toBe(true);
    replay.destroy();
  });

  it("tells where the pen is while a stroke is drawn, and who holds it", async () => {
    const brush = await brushP();
    const store = newStore();
    const a = timed(brush, T0 + 2000, 2000, ADA);
    const b = timed(brush, T0 + 5000, 1000, BO, 101, 2);
    store.transact("local", (tx) => {
      tx.addOp(DEFAULT_LAYER_ID, a, { brush });
      tx.addOp(DEFAULT_LAYER_ID, b, { brush });
    });
    const plan = planTimelapse(store, { fps: 30 });
    const [A, B] = plan.actions;
    const sa = decodeSamples(a.samples);
    const replay = new TimelapseDoc(store, plan);
    const live = new FakeLive();
    expect(replay.pen()).toBeNull();
    const seen: { x: number; y: number; by: string }[] = [];
    for (let f = 0; f < A.endFrame; f++) {
      replay.advanceTo(f, live);
      const p = replay.pen();
      if (p) seen.push(p);
    }
    // Ada's pen moves along her stroke, through its samples in order.
    expect(seen.length).toBeGreaterThan(20);
    expect(seen.every((p) => p.by === ADA)).toBe(true);
    const index = (p: { x: number; y: number }) =>
      Array.from(sa.x).findIndex((x, i) => x === p.x && sa.y[i] === p.y);
    const at = seen.map(index);
    expect(at.every((i) => i >= 0)).toBe(true);
    expect(at.every((k, i) => i === 0 || k >= at[i - 1])).toBe(true);
    // Her stroke ends: no pen until Bo's starts, then it's Bo's.
    replay.advanceTo(A.endFrame, live);
    if (B.startFrame > A.endFrame) expect(replay.pen()).toBeNull();
    replay.advanceTo(B.startFrame + 2, live);
    expect(replay.pen()?.by).toBe(BO);
    replay.advanceTo(plan.frames, live);
    expect(replay.pen()).toBeNull();
    // Without the renderer nothing is drawn live, so there is no pen.
    const still = new TimelapseDoc(store, plan);
    for (let f = 0; f < plan.frames; f++) {
      still.advanceTo(f);
      expect(still.pen()).toBeNull();
    }
    still.destroy();
    replay.destroy();
  });

  it("starts empty with the same layers and settings, and ends as the canvas", async () => {
    const brush = await brushP();
    const store = newStore();
    store.transact("local", (tx) => {
      const top = tx.addLayer({ name: "Top", createdBy: ADA });
      tx.addOp(DEFAULT_LAYER_ID, timed(brush, T0 + 1000, 800), { brush });
      tx.addOp(top, timed(brush, T0 + 2500, 600, BO, 101, 4), { brush });
      tx.addOp(DEFAULT_LAYER_ID, timed(brush, T0 + 4000, 900, ADA, 101, 5), { brush });
    });
    const plan = planTimelapse(store);
    const replay = new TimelapseDoc(store, plan);
    expect(replay.store.meta).toEqual(store.meta);
    expect(replay.store.layers().map((l) => l.name)).toEqual(store.layers().map((l) => l.name));
    const live = new FakeLive();
    for (let f = 0; f < plan.frames; f++) replay.advanceTo(f, live);
    expect(replay.done).toBe(true);
    for (const id of store.layerIds()) {
      expect(replay.store.ops(id).map((o) => o.id)).toEqual(store.ops(id).map((o) => o.id));
    }
    expect(live.calls.filter((c) => c.startsWith("commit"))).toHaveLength(3);
    expect(replay.store.audit().invalid).toEqual([]);
    // The source is untouched.
    expect(store.layers().reduce((s, l) => s + l.opCount, 0)).toBe(3);
    replay.destroy();
  });
});
