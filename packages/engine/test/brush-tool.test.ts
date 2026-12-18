import { Session } from "node:inspector/promises";
import { describe, expect, it, vi } from "vitest";
import { DAB_STRIDE, generateDabs, type DabList } from "../src/brush/dabs";
import { prepareBrush } from "../src/doc/store";
import { InputRouter } from "../src/input/router";
import type { StrokeOp } from "../src/doc/types";
import { planLayer, type StrokeSource } from "../src/render/sources";
import { concatSamples } from "../src/stroke/samples";
import { decodeSamples, MAX_SAMPLES_PER_OP } from "../src/stroke/smp1";
import { BrushTool, type StrokeRenderer } from "../src/tools/brush-tool";
import { newStore, TEST_BRUSH, USER } from "./fixtures/doc";
import { trace } from "./fixtures/traces";

/** Records the renderer calls the tool makes (the GPU side is covered by Playwright). */
class FakeRenderer implements StrokeRenderer {
  log: string[] = [];
  dabs: DabList | null = null;
  added = 0;
  beginLiveStroke(layerId: string, _b: unknown, _c: number, dabs: DabList) {
    this.dabs = dabs;
    this.log.push(`begin ${layerId}`);
  }
  liveDabsAdded() {
    this.added++;
  }
  cancelLiveStroke() {
    this.log.push("cancel");
  }
  commitLiveStroke(opIds: readonly string[]) {
    this.log.push(`commit ${opIds.length}`);
  }
  invalidate(layerId: string) {
    this.log.push(`invalidate ${layerId}`);
  }
}

async function setup(params = TEST_BRUSH) {
  const store = newStore();
  const renderer = new FakeRenderer();
  const tool = new BrushTool({ store, renderer, author: USER, seed: () => 1234 });
  tool.brush = await prepareBrush(params);
  tool.layerId = "L1";
  tool.color = 0x3366cc;
  return { store, renderer, tool };
}

const PEN = { pressure: true, tilt: true, twist: false };
const MOUSE = { pressure: false, tilt: false, twist: false };

function draw(tool: BrushTool, n: number, ch = PEN) {
  expect(tool.begin(ch, 1)).toBe(true);
  for (const s of trace(n, { pressure: true, tilt: true, time: true, seed: 9 }))
    tool.move(s.x, s.y, s.pressure!, s.tiltX!, s.tiltY!, 0, s.t!);
  return tool.end();
}

const bytes = (d: DabList) => new Uint8Array(d.data.buffer, 0, d.n * DAB_STRIDE * 4).slice();

describe("BrushTool commit", () => {
  it.each(["tiltX", "tiltY", "twist"] as const)(
    "rejects malformed %s through the real router, commit and replay path",
    async (field) => {
      const { store, renderer, tool } = await setup({ ...TEST_BRUSH, smoothing: 0 });
      const handlers = new Map<string, (e: unknown) => void>();
      const element = {
        addEventListener: (type: string, fn: (e: unknown) => void) => handlers.set(type, fn),
        removeEventListener: (type: string) => handlers.delete(type),
        getBoundingClientRect: () => ({ left: 0, top: 0 }),
        setPointerCapture() {},
        hasPointerCapture: () => false,
      };
      const router = new InputRouter(element as unknown as HTMLElement, {
        tool,
        renderer: {
          camera: { scale: 1, rotation: 0, flipX: false, tx: 0, ty: 0 },
        } as unknown as import("../src/render/renderer").Renderer,
      });
      const send = (type: string, x: number, t: number, extra = {}) =>
        handlers.get(type)!({
          pointerId: 7,
          pointerType: "pen",
          isPrimary: true,
          button: 0,
          buttons: type === "pointerup" ? 0 : 1,
          clientX: x,
          clientY: 10,
          pressure: 0.3,
          tiltX: 12,
          tiltY: -5,
          twist: 30,
          timeStamp: t,
          preventDefault() {},
          ...extra,
        });
      try {
        send("pointerdown", 10, 0);
        for (const [i, invalid] of [NaN, Infinity, -Infinity].entries())
          send("pointermove", 500 + i, 8 + i, { [field]: invalid });
        send("pointermove", 20, 16);
        send("pointermove", 30, 24);
        send("pointerup", 30, 32);
        const op = store.ops("L1")[0] as StrokeOp;
        const decoded = decodeSamples(op.samples);
        expect(Array.from(decoded.x)).toEqual([10, 20, 30]);
        expect(Array.from(decoded.tiltX!)).toEqual([12, 12, 12]);
        expect(Array.from(decoded.tiltY!)).toEqual([-5, -5, -5]);
        expect(Array.from(decoded.twist!)).toEqual([30, 30, 30]);
        expect(bytes(generateDabs(store.brush(op.brush)!, op.seed, decoded))).toEqual(
          bytes(renderer.dabs!),
        );
        store.undo();
        expect(store.ops("L1")).toHaveLength(0);
        store.redo();
        expect((store.ops("L1")[0] as StrokeOp).samples).toEqual(op.samples);
      } finally {
        router.destroy();
        store.destroy();
        store.doc.destroy();
      }
    },
  );

  it("commits stationary pen detail with stabilization and preserves replay and undo", async () => {
    const { store, renderer, tool } = await setup();
    try {
      tool.stabilize = 0.4;
      tool.begin({ ...PEN, twist: true }, 1);
      tool.move(10, 10, 0.1, 0, 0, 0, 10);
      tool.move(10, 10, 0.8, 12, -5, 90, 10);
      tool.end();
      const op = store.ops("L1")[0] as StrokeOp;
      const decoded = decodeSamples(op.samples);
      expect(decoded.n).toBe(2);
      expect(decoded.pressure![1]).toBeGreaterThan(decoded.pressure![0]);
      expect(decoded.tiltX![1]).toBe(12);
      expect(decoded.twist![1]).toBe(90);
      expect(bytes(generateDabs(store.brush(op.brush)!, op.seed, decoded))).toEqual(
        bytes(renderer.dabs!),
      );
      store.undo();
      expect(store.ops("L1")).toHaveLength(0);
      store.redo();
      expect((store.ops("L1")[0] as StrokeOp).samples).toEqual(op.samples);
    } finally {
      tool.cancel();
      store.destroy();
      store.doc.destroy();
    }
  });

  it("uses the calibrated brush only for pressure channels; replay and an in-flight stroke keep that brush", async () => {
    const { store, renderer, tool } = await setup();
    try {
      const base = tool.brush!;
      const pen = await prepareBrush({
        ...TEST_BRUSH,
        dynamics: {
          ...TEST_BRUSH.dynamics,
          pressure: { ...TEST_BRUSH.dynamics.pressure, curve: [0.25, 0.625, 0.75, 0.875] },
        },
      });
      tool.penBrush = pen;
      expect(tool.begin(PEN, 1)).toBe(true);
      for (const s of trace(40, { pressure: true, tilt: true, time: true }))
        tool.move(s.x, s.y, s.pressure!, s.tiltX!, s.tiltY!, 0, s.t!);
      tool.penBrush = base; // a setting change cannot rewrite a stroke already underway
      expect(tool.end()).not.toBeNull();
      const op = store.ops("L1")[0] as StrokeOp;
      expect(op.brush).toBe(pen.hash);
      expect(store.brush(op.brush)).toEqual(pen.params);
      expect(bytes(generateDabs(pen.params, op.seed, decodeSamples(op.samples)))).toEqual(
        bytes(renderer.dabs!),
      );
      tool.penBrush = pen;
      draw(tool, 40, MOUSE);
      expect((store.ops("L1")[1] as StrokeOp).brush).toBe(base.hash);
    } finally {
      tool.cancel();
      store.destroy();
      store.doc.destroy();
    }
  });

  it("commits one stroke op in one undo step, merged by the renderer first", async () => {
    const { store, renderer, tool } = await setup();
    const r = draw(tool, 150);
    expect(r?.opIds).toHaveLength(1);
    expect(renderer.log).toEqual(["begin L1", "commit 1"]);
    const ops = store.ops("L1") as StrokeOp[];
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({ k: "stroke", by: USER, color: 0x3366cc, seed: 1234 });
    expect(store.canUndo()).toBe(true);
    store.undo();
    expect(store.ops("L1")).toHaveLength(0);
  });

  it("keeps the brush, colour and layer it started with when they change mid-stroke", async () => {
    // Regression: the studio prepares brushes asynchronously and [ ] resize mid-stroke; the
    // stored op must describe the stroke that was drawn, or a later tile rebuild changes it
    // (an ink line stored as an eraser vanished).
    const { store, tool } = await setup();
    const started = tool.brush!;
    const eraser = await prepareBrush({ ...TEST_BRUSH, size: 31, eraser: true });
    expect(tool.begin(PEN, 1)).toBe(true);
    let i = 0;
    for (const s of trace(120, { pressure: true, tilt: true, time: true, seed: 9 })) {
      if (i++ === 60) {
        tool.brush = eraser;
        tool.color = 0xff0000;
        tool.layerId = "nope";
      }
      tool.move(s.x, s.y, s.pressure!, s.tiltX!, s.tiltY!, 0, s.t!);
    }
    expect(tool.end()?.opIds).toHaveLength(1);
    const op = (store.ops("L1") as StrokeOp[])[0];
    expect(op.brush).toBe(started.hash);
    expect(op.color).toBe(0x3366cc);
  });

  it("live ≡ replay: the committed op regenerates exactly the dabs drawn live", async () => {
    const { store, renderer, tool } = await setup();
    draw(tool, 300);
    const liveDabs = bytes(renderer.dabs!);
    const plan = planLayer(
      store.ops("L1"),
      () => undefined,
      (h) => store.brush(h),
    );
    const src = plan.sources[0] as StrokeSource;
    const replay = generateDabs(src.brush, src.seed, concatSamples(src.samples.map(decodeSamples)));
    expect(Buffer.compare(bytes(replay), liveDabs)).toBe(0);
    // The op bbox covers every dab.
    const [x, y, w, h] = (store.ops("L1")[0] as StrokeOp).bbox;
    expect([x, y, x + w, y + h]).toEqual([
      Math.floor(replay.minX),
      Math.floor(replay.minY),
      Math.ceil(replay.maxX),
      Math.ceil(replay.maxY),
    ]);
  });

  it("strokes past 65 535 samples split into continuation ops that replay as one", async () => {
    const { store, renderer, tool } = await setup({ ...TEST_BRUSH, spacing: 2, size: 2 });
    tool.begin(MOUSE, 1);
    const n = MAX_SAMPLES_PER_OP + 10;
    for (let i = 0; i < n; i++)
      tool.move((i % 2000) * 0.5, Math.floor(i / 2000) * 3, 0.5, 0, 0, 0, i * 4);
    const r = tool.end()!;
    expect(r.opIds).toHaveLength(2);
    const ops = store.ops("L1") as StrokeOp[];
    expect(ops[1].cont).toBe(ops[0].id);
    const src = planLayer(
      ops,
      () => undefined,
      (h) => store.brush(h),
    ).sources;
    expect(src).toHaveLength(1);
    const s = src[0] as StrokeSource;
    const replay = generateDabs(s.brush, s.seed, concatSamples(s.samples.map(decodeSamples)));
    expect(Buffer.compare(bytes(replay), bytes(renderer.dabs!))).toBe(0);
  });

  it("mouse strokes carry no pressure channel (pressure is never simulated)", async () => {
    const { store, tool } = await setup();
    draw(tool, 50, MOUSE);
    const d = decodeSamples((store.ops("L1")[0] as StrokeOp).samples);
    expect(d.pressure).toBeUndefined();
    expect(d.tiltX).toBeUndefined();
    expect(d.dt).toBeDefined();
  });

  it("cancel commits nothing", async () => {
    const { store, renderer, tool } = await setup();
    tool.begin(PEN, 1);
    tool.move(1, 1, 0.5, 0, 0, 0, 1);
    tool.move(9, 9, 0.5, 0, 0, 0, 9);
    tool.cancel();
    expect(tool.end()).toBeNull();
    expect(store.ops("L1")).toHaveLength(0);
    expect(renderer.log).toEqual(["begin L1", "cancel"]);
  });

  it("refuses to draw with brushes the renderer can't draw, without a layer, or read-only", async () => {
    const { tool, store } = await setup({
      ...TEST_BRUSH,
      grain: { textureId: "g", scale: 1, depth: 0.5 },
    });
    expect(tool.begin(PEN, 1)).toBe(false);
    tool.brush = await prepareBrush(TEST_BRUSH);
    tool.layerId = null;
    expect(tool.begin(PEN, 1)).toBe(false);
    tool.layerId = "L1";
    store.transact("local", (tx) => tx.updateLayer("L1", { locked: true }));
    expect(tool.canDraw()).toEqual({ ok: false, reason: "layer locked" });
    store.transact("local", (tx) => tx.updateLayer("L1", { locked: false, visible: false }));
    expect(tool.canDraw()).toEqual({ ok: false, reason: "layer hidden" });
    store.transact("local", (tx) => tx.updateLayer("L1", { visible: true }));
    expect(tool.begin(PEN, 1)).toBe(true);
    tool.cancel();
    store.doc.getMap("meta").set("schemaVersion", 999); // a newer document opens read-only
    expect(store.readOnly).toBe(true);
    expect(tool.begin(PEN, 1)).toBe(false);
  });

  it("a failed commit makes the renderer rebuild the layer", async () => {
    const { store, tool, renderer } = await setup();
    expect(tool.begin(PEN, 1)).toBe(true);
    for (const p of trace(20, { pressure: true, tilt: true, time: true, seed: 9 }))
      tool.move(p.x, p.y, p.pressure!, p.tiltX!, p.tiltY!, 0, p.t!);
    // The document rejects the commit (e.g. storage or validation failure).
    const spy = vi.spyOn(store, "transact").mockImplementation(() => {
      throw new Error("rejected");
    });
    expect(() => tool.end()).toThrow("rejected");
    spy.mockRestore();
    expect(renderer.log.at(-1)).toBe("invalidate L1");
  });
});

describe("P3: pointermove handler work (filter → samples → dabs)", () => {
  type Frame = { functionName: string; url: string; lineNumber: number };
  type Node = { callFrame: Frame; selfSize: number; children: Node[] };

  /**
   * Bytes allocated with an engine source frame (src/stroke, src/brush, src/tools, src/input)
   * on the stack, from V8's sampling heap profiler, including objects already collected. Test
   * and runner allocations (vitest's own bookkeeping) are excluded by construction.
   */
  async function engineAllocations(run: () => void) {
    const session = new Session();
    session.connect();
    await session.post("HeapProfiler.enable");
    await session.post("HeapProfiler.startSampling", {
      samplingInterval: 64,
      includeObjectsCollectedByMajorGC: true,
      includeObjectsCollectedByMinorGC: true,
    } as never);
    run();
    const { profile } = (await session.post("HeapProfiler.stopSampling")) as {
      profile: { head: Node };
    };
    session.disconnect();
    const ours = /\/src\/(stroke|brush|tools|input|core)\//;
    const hits: string[] = [];
    let bytes = 0;
    const walk = (n: Node, inEngine: string | null) => {
      const here = ours.test(n.callFrame.url)
        ? `${n.callFrame.functionName}@${n.callFrame.url.split("/src/")[1]}:${n.callFrame.lineNumber}`
        : inEngine;
      if (here && n.selfSize > 0) {
        bytes += n.selfSize;
        hits.push(`${here} ${n.selfSize} B`);
      }
      for (const c of n.children) walk(c, here);
    };
    walk(profile.head, null);
    return { bytes, hits };
  }

  it("allocates nothing per event in steady state and stays far under 1 ms per event", async () => {
    const { tool } = await setup({
      ...TEST_BRUSH,
      size: 200,
      spacing: 0.05,
      smoothing: 0.5,
      stabilization: 0.3,
    });
    const N = 30_000;
    const pts = trace(N, { pressure: true, tilt: true, time: true, seed: 4 });
    const X = new Float64Array(pts.map((p) => p.x));
    const Y = new Float64Array(pts.map((p) => p.y));
    const P = new Float64Array(pts.map((p) => p.pressure!));
    const T = new Float64Array(pts.map((p) => p.t!));
    const v = tool.input;
    // What the router does per coalesced sample: fill the input slot, call moveInput().
    const event = (i: number) => {
      v[0] = X[i];
      v[1] = Y[i];
      v[2] = P[i];
      v[3] = 20;
      v[4] = -10;
      v[6] = T[i];
      tool.moveInput();
    };
    const stroke = (from: number, to: number) => {
      for (let i = from; i < to; i++) event(i);
    };
    // Warm up: JIT tiers, and the one-time growth of the reusable sample/dab buffers.
    for (let r = 0; r < 3; r++) {
      tool.begin(PEN, 1);
      stroke(0, N);
      tool.cancel();
    }
    tool.begin(PEN, 1);
    stroke(0, 1000);
    const t0 = performance.now();
    const { bytes, hits } = await engineAllocations(() => stroke(1000, N));
    const msPerEvent = (performance.now() - t0) / (N - 1000);
    tool.cancel();
    console.log(
      `P3: ${msPerEvent.toFixed(4)} ms/event (incl. profiler overhead); ` +
        `${bytes} B sampled in engine frames over ${N - 1000} events`,
    );
    expect(msPerEvent).toBeLessThan(1);
    expect(hits).toEqual([]);
    expect(bytes).toBe(0);
  });
});

describe("BrushTool: eraser on every layer", () => {
  it("erases the other drawable layers in the same undo step; skips locked, hidden and image layers", async () => {
    const { store, tool } = await setup({ ...TEST_BRUSH, eraser: true });
    store.transact("local", (tx) => {
      for (const [id, kind] of [
        ["L2", undefined],
        ["L3", undefined],
        ["LK", undefined],
        ["LH", undefined],
        ["IM", "image"],
      ] as const)
        tx.addLayer({ id, name: id, createdBy: USER, ...(kind ? { kind } : {}) });
      tx.updateLayer("LK", { locked: true });
      tx.updateLayer("LH", { visible: false });
    });
    const undoBefore = store.canUndo();
    tool.eraseAlso = () => ["L1", "L2", "L3", "LK", "LH", "IM", "gone"];
    // Long enough to split into continued ops: each copy keeps its own chain.
    const r = draw(tool, MAX_SAMPLES_PER_OP + 40);
    expect(r?.opIds.length).toBeGreaterThan(1);
    const l1 = store.ops("L1") as StrokeOp[];
    for (const id of ["L2", "L3"]) {
      const ops = store.ops(id) as StrokeOp[];
      expect(ops).toHaveLength(l1.length);
      ops.forEach((op, i) => {
        expect(op.id).not.toBe(l1[i].id);
        expect({ ...op, id: 0, cont: 0 }).toEqual({ ...l1[i], id: 0, cont: 0 });
        expect(op.cont).toBe(i === 0 ? undefined : ops[i - 1].id);
      });
    }
    for (const id of ["LK", "LH", "IM"]) expect(store.ops(id)).toHaveLength(0);
    // One undo takes the stroke off every layer.
    store.undo();
    for (const id of ["L1", "L2", "L3"]) expect(store.ops(id)).toHaveLength(0);
    expect(store.canUndo()).toBe(undoBefore);
  });

  it("brushes never copy themselves to other layers", async () => {
    const { store, tool } = await setup();
    store.transact("local", (tx) => tx.addLayer({ id: "L2", name: "L2", createdBy: USER }));
    tool.eraseAlso = () => ["L2"];
    draw(tool, 80);
    expect(store.ops("L1")).toHaveLength(1);
    expect(store.ops("L2")).toHaveLength(0);
  });
});

describe("BrushTool onLive (live preview for others)", () => {
  type Ev = { id: string; pts: [number, number][]; end: string | null };
  function listen(tool: BrushTool) {
    const evs: Ev[] = [];
    tool.onLive = (id, s, from, end) => {
      const pts: [number, number][] = [];
      for (let i = from; i < s.n; i++) pts.push([s.x[i], s.y[i]]);
      evs.push({ id, pts, end });
    };
    return evs;
  }

  it("reports the brush's smoothed samples, not the raw input, under the first op's id", async () => {
    const { store, tool } = await setup();
    tool.stabilize = 0.4;
    const evs = listen(tool);
    expect(tool.begin(PEN, 1)).toBe(true);
    const raw = trace(120, { pressure: true, tilt: true, time: true, seed: 9 });
    for (const s of raw) tool.move(s.x, s.y, s.pressure!, s.tiltX!, s.tiltY!, 0, s.t!);
    const filtered = tool.sampleBuffer;
    const r = tool.end();
    expect(r?.opIds).toHaveLength(1);
    // One stroke id throughout: the id its first op was committed with.
    expect(new Set(evs.map((e) => e.id))).toEqual(new Set([r!.opIds[0]]));
    expect((store.ops("L1")[0] as StrokeOp).id).toBe(evs[0].id);
    // Exactly the brush's samples, in order, each once (stabilizer tail included).
    const sent = evs.flatMap((e) => e.pts);
    expect(sent).toHaveLength(filtered.n);
    sent.forEach(([x, y], i) => {
      expect(x).toBe(filtered.x[i]);
      expect(y).toBe(filtered.y[i]);
    });
    // …which are smoothed: they leave the raw pointer path.
    const off = sent
      .slice(0, raw.length)
      .some(([x, y], i) => Math.hypot(x - raw[i].x, y - raw[i].y) > 0.5);
    expect(off).toBe(true);
    expect(evs.slice(0, -1).every((e) => e.end === null)).toBe(true);
    expect(evs.at(-1)!.end).toBe("commit");
  });

  it("names a long stroke by its first op (continuations get their own ids)", async () => {
    const { tool } = await setup();
    const evs = listen(tool);
    const r = draw(tool, MAX_SAMPLES_PER_OP + 50);
    expect(r!.opIds.length).toBeGreaterThan(1);
    expect(evs[0].id).toBe(r!.opIds[0]);
    expect(r!.opIds.slice(1)).not.toContain(evs[0].id);
  });

  it("says when a stroke is discarded, and each stroke has a new id", async () => {
    const { store, tool } = await setup();
    const evs = listen(tool);
    expect(tool.begin(MOUSE, 1)).toBe(true);
    for (const s of trace(30, { time: true, seed: 3 })) tool.move(s.x, s.y, 0, 0, 0, 0, s.t!);
    tool.cancel();
    expect(evs.at(-1)!.end).toBe("cancel");
    expect(store.ops("L1")).toHaveLength(0);
    const first = evs[0].id;
    evs.length = 0;
    draw(tool, 40, MOUSE);
    expect(evs[0].id).not.toBe(first);
    expect(evs.at(-1)!.end).toBe("commit");
  });

  it("stays quiet without a listener and when drawing is refused", async () => {
    const { store, tool } = await setup();
    expect(draw(tool, 40)?.opIds).toHaveLength(1); // no onLive: unchanged behaviour
    const evs = listen(tool);
    tool.layerId = "missing";
    expect(tool.begin(PEN, 1)).toBe(false);
    tool.move(1, 1, 0.5, 0, 0, 0, 1);
    expect(tool.end()).toBeNull();
    expect(evs).toHaveLength(0);
    expect(store.ops("L1")).toHaveLength(1);
  });
});
