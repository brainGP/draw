import { Session } from "node:inspector/promises";
import { describe, expect, it } from "vitest";
import {
  InkPredictor,
  PREDICT_LEAD_MS,
  PREDICT_MAX_PX,
  PREDICT_STALE_MS,
} from "../src/input/predict";
import { InputRouter, type InkPrediction } from "../src/input/router";
import type { BrushTool } from "../src/tools/brush-tool";
import type { Renderer } from "../src/render/renderer";

describe("InkPredictor", () => {
  it("extrapolates one frame ahead along the pen's velocity", () => {
    const p = new InkPredictor();
    for (let i = 0; i <= 5; i++) p.push(100 + i * 4, 50, i * 8); // 0.5 px/ms to the right
    const out = [0, 0];
    expect(p.extrapolate(out)).toBe(true);
    expect(out[0]).toBeCloseTo(120 + 0.5 * PREDICT_LEAD_MS, 5);
    expect(out[1]).toBeCloseTo(50, 5);
  });

  it("predicts nothing from one sample, a pen at rest, or a pause", () => {
    const p = new InkPredictor();
    const out = [0, 0];
    p.push(10, 10, 0);
    expect(p.extrapolate(out)).toBe(false);
    for (let i = 1; i < 5; i++) p.push(10, 10, i * 8); // not moving
    expect(p.extrapolate(out)).toBe(false);
    for (let i = 5; i < 10; i++) p.push(10 + (i - 4) * 5, 10, i * 8);
    expect(p.extrapolate(out)).toBe(true);
    // The last sample is old by the time we'd draw: no tail.
    expect(p.extrapolate(out, 72 + PREDICT_STALE_MS + 1)).toBe(false);
    // A long gap between samples restarts the velocity.
    p.push(200, 10, 1000);
    expect(p.extrapolate(out)).toBe(false);
  });

  it("never leads the last sample by more than PREDICT_MAX_PX", () => {
    const p = new InkPredictor();
    for (let i = 0; i <= 3; i++) p.push(i * 40, 0, i * 4); // 10 px/ms: a flick
    const out = [0, 0];
    expect(p.extrapolate(out)).toBe(true);
    expect(Math.hypot(out[0] - p.lastX, out[1] - p.lastY)).toBeCloseTo(PREDICT_MAX_PX, 5);
    // The browser's own prediction is clamped the same way.
    expect(p.fromPoint(p.lastX + 300, p.lastY + 400, out)).toBe(true);
    expect(Math.hypot(out[0] - p.lastX, out[1] - p.lastY)).toBeCloseTo(PREDICT_MAX_PX, 5);
    expect(p.fromPoint(Number.NaN, 0, out)).toBe(false);
  });

  it("ignores non-finite samples and time going backwards", () => {
    const p = new InkPredictor();
    p.push(0, 0, 0);
    p.push(Number.NaN, 0, 8);
    expect(p.count).toBe(1);
    p.push(4, 0, 8);
    p.push(8, 0, 4); // backwards: start over from here
    expect(p.count).toBe(1);
  });

  it("allocates nothing per sample (P3)", async () => {
    const p = new InkPredictor();
    const out = new Float64Array(2);
    // One continuous stroke across warm-up and measurement. Restarting at i = 0 would send
    // time backwards, take push()'s rare restart branch and deoptimize it, which boxes a few
    // numbers (about 4-6 KB, once per restart) inside the measured window.
    let i = 0;
    const run = (n: number) => {
      for (const end = i + n; i < end; i++) {
        p.push(i * 0.7, Math.sin(i / 30) * 40, i * 4);
        if (!p.extrapolate(out)) p.fromPoint(i, i, out);
      }
    };
    run(20_000); // warm up the JIT
    type Node = {
      callFrame: { url: string; functionName: string };
      selfSize: number;
      children: Node[];
    };
    const N = 50_000;
    /** Bytes V8's sampling heap profiler attributes to the predictor over one run of N samples. */
    const sampled = async () => {
      const session = new Session();
      session.connect();
      await session.post("HeapProfiler.enable");
      await session.post("HeapProfiler.startSampling", {
        samplingInterval: 64,
        includeObjectsCollectedByMajorGC: true,
        includeObjectsCollectedByMinorGC: true,
      } as never);
      run(N);
      const { profile } = (await session.post("HeapProfiler.stopSampling")) as {
        profile: { head: Node };
      };
      session.disconnect();
      let bytes = 0;
      const walk = (n: Node, ours: boolean) => {
        const here =
          ours ||
          /\/src\/input\/predict/.test(n.callFrame.url) ||
          // Optimized code inlines push()/extrapolate() into run(), so its frame counts too.
          (n.callFrame.functionName === "run" && /predict\.test/.test(n.callFrame.url));
        if (here) bytes += n.selfSize;
        for (const c of n.children) walk(c, here);
      };
      walk(profile.head, false);
      return bytes;
    };
    // JIT tier-ups and deopts box numbers for a while in whichever window they land in: seen
    // 0-6 KB here and up to ~97 KB in one window on a Mac. A real per-sample allocation shows in
    // every window: an array per sample measured about 3.2 MB (64 B per sample). So take the
    // quietest of three windows and allow under 10 B per sample (500 KB), well between the two.
    const windows = [await sampled(), await sampled(), await sampled()];
    const bytes = Math.min(...windows);
    expect(bytes, `bytes sampled per ${N}-sample window: ${windows.join(", ")}`).toBeLessThan(
      N * 10,
    );
  });
});

describe("InputRouter: predicted ink", () => {
  type Handler = (e: unknown) => void;
  function setup(opts: { predicted?: (e: Record<string, number>) => unknown[] } = {}) {
    const handlers = new Map<string, Handler>();
    const el = {
      addEventListener: (t: string, h: Handler) => handlers.set(t, h),
      removeEventListener: (t: string) => handlers.delete(t),
      getBoundingClientRect: () => ({ left: 10, top: 20, width: 800, height: 600 }),
      setPointerCapture: () => {},
      hasPointerCapture: () => false,
      releasePointerCapture: () => {},
    };
    const fed: number[] = [];
    const tool = {
      input: new Float64Array(7),
      begin: () => true,
      moveInput: () => fed.push(tool.input[0]),
      move: (x: number) => fed.push(x),
      end: () => ({ opIds: ["a"], samples: fed.length, dabs: 1 }),
      cancel: () => {},
    };
    const seen: (InkPrediction | null)[] = [];
    const router = new InputRouter(el as unknown as HTMLElement, {
      renderer: {
        camera: { scale: 2, rotation: 0, flipX: false, tx: 0, ty: 0 },
      } as unknown as Renderer,
      tool: tool as unknown as BrushTool,
      onPredict: (p) => seen.push(p && { ...p }),
    });
    let t = 0;
    const ev = (type: string, extra: Record<string, number> = {}) => {
      const e = {
        pointerId: 1,
        pointerType: "mouse",
        isPrimary: true,
        button: 0,
        buttons: 1,
        clientX: 110,
        clientY: 120,
        pressure: 0.5,
        tiltX: 0,
        tiltY: 0,
        twist: 0,
        timeStamp: (t += 8),
        preventDefault() {},
        ...extra,
      } as Record<string, unknown>;
      if (opts.predicted) e.getPredictedEvents = () => opts.predicted!(extra);
      handlers.get(type)!(e);
    };
    return { ev, seen, fed, router };
  }

  it("hands out a tail ahead of the pen, in view px, and takes it away at pointerup", () => {
    const { ev, seen, fed } = setup();
    ev("pointerdown");
    for (let i = 1; i <= 4; i++) ev("pointermove", { clientX: 110 + i * 8 });
    const last = seen.at(-1)!;
    expect(last.rawX).toBe(132); // view px: client minus the element's left
    expect(last.x).toBeGreaterThan(last.rawX); // ahead, in the direction of travel
    expect(last.y).toBeCloseTo(100, 5);
    const samplesBefore = fed.length;
    ev("pointerup", { clientX: 142, buttons: 0 });
    expect(seen.at(-1)).toBeNull();
    // Predictions never reach the brush: one sample per event, nothing more.
    expect(samplesBefore).toBe(5);
  });

  it("prefers the browser's own predicted point, clamped", () => {
    const { ev, seen } = setup({
      predicted: (x) => [{ clientX: (x.clientX ?? 110) + 6, clientY: 125 }],
    });
    ev("pointerdown");
    ev("pointermove", { clientX: 118 });
    expect(seen.at(-1)).toEqual({ rawX: 108, rawY: 100, x: 114, y: 105 });
  });

  it("takes the tail away when the stroke is cancelled", () => {
    const { ev, seen, router } = setup();
    ev("pointerdown");
    ev("pointermove", { clientX: 120 });
    ev("pointermove", { clientX: 130 });
    expect(seen.at(-1)).not.toBeNull();
    router.cancel("pinch");
    expect(seen.at(-1)).toBeNull();
  });
});
