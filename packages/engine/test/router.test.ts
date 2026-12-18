import { describe, expect, it } from "vitest";
import { InputRouter, type StrokeResult } from "../src/input/router";
import type { BrushTool, StrokeChannels } from "../src/tools/brush-tool";
import type { Renderer } from "../src/render/renderer";

/**
 * The router against a fake element (Node, no DOM). Pointer capture events are delivered by
 * hand, in the order browsers can deliver them.
 */
type Handler = (e: unknown) => void;

function setup() {
  const handlers = new Map<string, Handler>();
  const rootHandlers = new Map<string, Handler>();
  const captured = new Set<number>();
  const el = {
    ownerDocument: {
      defaultView: {
        addEventListener: (t: string, h: Handler) => rootHandlers.set(t, h),
        removeEventListener: (t: string) => rootHandlers.delete(t),
      },
    },
    addEventListener: (t: string, h: Handler) => handlers.set(t, h),
    removeEventListener: (t: string) => handlers.delete(t),
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
    setPointerCapture: (id: number) => {
      captures++;
      captured.add(id);
    },
    hasPointerCapture: (id: number) => captured.has(id),
    releasePointerCapture: (id: number) => captured.delete(id),
  };
  let active = false;
  let n = 0;
  const channels: StrokeChannels[] = [];
  const samples: number[][] = [];
  const tool = {
    input: new Float64Array(7),
    begin: (ch: StrokeChannels) => {
      channels.push(ch);
      active = true;
      n = 0;
      return true;
    },
    moveInput: () => {
      samples.push(Array.from(tool.input));
      n++;
    },
    move: (...values: number[]) => {
      samples.push(values);
      n++;
    },
    end: () => {
      if (!active) return null;
      active = false;
      return n > 1 ? { opIds: [`op${n}`], samples: n, dabs: n } : null;
    },
    cancel: () => {
      active = false;
    },
  };
  const renderer = { camera: { scale: 1, rotation: 0, flipX: false, tx: 0, ty: 0 } };
  const results: StrokeResult[] = [];
  let captures = 0;
  const router = new InputRouter(el as unknown as HTMLElement, {
    renderer: renderer as unknown as Renderer,
    tool: tool as unknown as BrushTool,
    onStroke: (r) => results.push(r),
  });
  let t = 0;
  const ev = (type: string, extra: Record<string, unknown> = {}) =>
    handlers.get(type)!({
      pointerId: 1,
      pointerType: "mouse",
      isPrimary: true,
      button: 0,
      buttons: 1,
      clientX: 100,
      clientY: 100,
      pressure: 0.5,
      tiltX: 0,
      tiltY: 0,
      twist: 0,
      timeStamp: (t += 8),
      preventDefault() {},
      ...extra,
    });
  const stroke = (x0: number) => {
    ev("pointerdown", { clientX: x0 });
    for (let i = 1; i <= 5; i++) ev("pointermove", { clientX: x0 + i * 10 });
    ev("pointerup", { clientX: x0 + 60, buttons: 0 });
  };
  return { ev, stroke, results, router, channels, samples, rootHandlers, captures: () => captures };
}

describe("InputRouter: discards and late signals", () => {
  it("continues the owned stroke after capture loss and releases window listeners on destroy", () => {
    const h = setup();
    h.ev("pointerdown");
    h.ev("pointermove", { clientX: 110 });
    h.ev("lostpointercapture");
    const outside = {
      target: {},
      pointerId: 1,
      pointerType: "mouse",
      clientX: 900,
      clientY: 100,
      pressure: 0.5,
      timeStamp: 40,
      preventDefault() {},
    };
    h.rootHandlers.get("pointermove")!({ ...outside, pointerId: 2 });
    expect(h.samples).toHaveLength(2);
    h.rootHandlers.get("pointermove")!(outside);
    h.rootHandlers.get("pointerup")!({ ...outside, buttons: 0 });
    expect(h.results).toHaveLength(1);
    expect(h.samples.at(-1)?.[0]).toBe(900);
    h.router.destroy();
    expect(h.rootHandlers.size).toBe(0);
  });

  it("window blur commits the visible stroke exactly once", () => {
    const h = setup();
    h.ev("pointerdown");
    h.ev("pointermove", { clientX: 110 });
    h.rootHandlers.get("blur")!({});
    h.ev("pointerup");
    expect(h.results).toHaveLength(1);
    h.router.destroy();
  });

  it.each(["pen", "mouse", "touch"])(
    "missing pressure/tilt fields degrade to channel-free %s input",
    (pointerType) => {
      const h = setup();
      h.ev("pointerdown", {
        pointerType,
        pressure: undefined,
        tiltX: undefined,
        tiltY: undefined,
        twist: undefined,
      });
      expect(h.channels).toEqual([{ pressure: false, tilt: false, twist: false }]);
      expect(h.samples).toHaveLength(1);
      expect(h.router.classifier.pen.pressure).toBe("unknown");
      h.router.destroy();
    },
  );

  it("drops a missing pressure reading inside a real-pressure stroke rather than inventing one", () => {
    const h = setup();
    h.ev("pointerdown", { pointerType: "pen", pressure: 0.01 });
    h.ev("pointermove", { pointerType: "pen", pressure: undefined });
    h.ev("pointermove", { pointerType: "pen", pressure: 0.02 });
    expect(h.samples.map((s) => s[2])).toEqual([0.01, 0.02]);
    h.router.destroy();
  });

  it("keeps tilt available even if pressure is missing on the first contact", () => {
    const h = setup();
    h.ev("pointerdown", { pointerType: "pen", pressure: undefined, tiltX: 20, tiltY: -10 });
    expect(h.channels[0]).toEqual({ pressure: false, tilt: true, twist: false });
    expect(h.samples[0].slice(3, 5)).toEqual([20, -10]);
    h.router.destroy();
  });

  it("a new analog contact immediately overrides a previous binary fallback", () => {
    const h = setup();
    h.ev("pointerdown", { pointerType: "pen" });
    for (let i = 0; i < 16; i++) h.ev("pointermove", { pointerType: "pen" });
    h.ev("pointerup", { pointerType: "pen", buttons: 0 });
    expect(h.router.classifier.pen.pressure).toBe("binary");
    h.ev("pointerdown", { pointerType: "pen", pressure: 0.01, tiltX: 15 });
    expect(h.channels[1]).toEqual({ pressure: true, tilt: true, twist: false });
    h.router.destroy();
  });

  it("starts a genuine low-pressure stroke without waiting for 16 samples", () => {
    const h = setup();
    h.ev("pointerdown", { pointerType: "pen", pressure: 1 / 8192, tiltX: 12 });
    expect(h.channels).toEqual([{ pressure: true, tilt: true, twist: false }]);
    expect(h.samples[0][2]).toBe(1 / 8192);
    h.ev("pointermove", { pointerType: "pen", pressure: 0.003 });
    expect(h.samples[1][2]).toBe(0.003);
    h.router.destroy();
  });

  it("constant fallback stays channel-free; late analog evidence applies on the next stroke", () => {
    const h = setup();
    h.ev("pointerdown", { pointerType: "pen" });
    for (let i = 0; i < 17; i++) h.ev("pointermove", { pointerType: "pen" });
    expect(h.channels[0]).toEqual({ pressure: false, tilt: false, twist: false });
    for (const pressure of [0.1, 0.2, 0.3]) h.ev("pointermove", { pointerType: "pen", pressure });
    expect(h.router.classifier.pen.pressure).toBe("real");
    expect(h.channels).toHaveLength(1); // never restart or rewrite the active stroke
    h.ev("pointerup", { pointerType: "pen", pressure: 0, buttons: 0 });
    h.ev("pointerdown", { pointerType: "pen", pressure: 0.1 });
    expect(h.channels[1].pressure).toBe(true);
    h.router.destroy();
  });

  it("keeps coalesced pen samples and ignores another pointer's touch samples", () => {
    const h = setup();
    h.ev("pointerdown", { pointerType: "pen", pressure: 0.1 });
    h.ev("pointermove", { pointerType: "touch", pointerId: 2, pressure: 0.9 });
    expect(h.samples).toHaveLength(1);
    h.ev("pointermove", {
      pointerType: "pen",
      getCoalescedEvents: () => [
        { clientX: 101, clientY: 101, pressure: 0.11, tiltX: 5, tiltY: 0, twist: 0, timeStamp: 9 },
        { clientX: 102, clientY: 102, pressure: 0.12, tiltX: 6, tiltY: 0, twist: 0, timeStamp: 10 },
      ],
    });
    expect(h.samples.map((s) => s[2])).toEqual([0.1, 0.11, 0.12]);
    h.router.destroy();
  });

  it.each(["mouse", "touch"])(
    "never enables pen channels for %s even with pressure-looking values",
    (pointerType) => {
      const h = setup();
      h.ev("pointerdown", { pointerType, pressure: 0.123, tiltX: 45, twist: 80 });
      expect(h.channels[0]).toEqual({ pressure: false, tilt: false, twist: false });
      h.router.destroy();
    },
  );

  it("ignores the previous stroke's late lostpointercapture (mouse reuses pointerId 1)", () => {
    const { ev, results } = setup();
    // Stroke A.
    ev("pointerdown");
    ev("gotpointercapture");
    ev("pointermove", { clientX: 120 });
    ev("pointerup", { buttons: 0 });
    // Stroke B starts before A's lost-capture event arrives.
    ev("pointerdown", { clientX: 300 });
    ev("lostpointercapture"); // A's, delivered late
    ev("gotpointercapture"); // B's
    ev("pointermove", { clientX: 340 });
    ev("pointerup", { clientX: 360, buttons: 0 });
    expect(results.map((r) => r.committed)).toEqual([true, true]);
  });

  it("keeps the stroke when its own capture is lost mid-stroke; it ends at pointerup", () => {
    const { ev, results, captures } = setup();
    ev("pointerdown");
    ev("gotpointercapture");
    ev("pointermove", { clientX: 140 });
    ev("lostpointercapture"); // the browser dropped capture; the button is still down
    ev("pointermove", { clientX: 160 }); // captures again here (not inside the lost handler)
    ev("gotpointercapture");
    ev("lostpointercapture"); // dropped again: no further attempts, still no discard
    ev("pointermove", { clientX: 170 });
    ev("pointerup", { buttons: 0 });
    expect(results).toEqual([
      { committed: true, opIds: ["op4"], pointerType: "mouse", recovered: "lost-capture" },
    ]);
    expect(captures()).toBe(2); // the stroke's own capture plus one retry
  });

  it("capture lost because the button was released outside: the next event ends the stroke", () => {
    const { ev, results } = setup();
    ev("pointerdown");
    ev("gotpointercapture");
    ev("pointermove", { clientX: 140 });
    ev("lostpointercapture"); // released outside the page: no pointerup for us
    ev("pointermove", { clientX: 30, buttons: 0 }); // back over the canvas, button up
    ev("pointerdown", { clientX: 300 });
    ev("pointermove", { clientX: 320 });
    ev("pointerup", { buttons: 0 });
    expect(results).toEqual([
      { committed: true, opIds: ["op2"], pointerType: "mouse", recovered: "lost-capture" },
      { committed: true, opIds: ["op2"], pointerType: "mouse" },
    ]);
  });

  it("names pointercancel, caller cancels and empty strokes", () => {
    const { ev, results, router } = setup();
    ev("pointerdown");
    ev("pointercancel");
    ev("pointerdown");
    ev("pointermove", { clientX: 150 });
    router.cancel("tool-switch");
    ev("pointerdown");
    ev("pointerup", { buttons: 0 }); // down only: the fake tool treats a single sample as empty (no dabs)
    expect(results.map((r) => r.reason)).toEqual(["pointercancel", "tool-switch", "empty"]);
  });

  it("finish() keeps the stroke in progress (tool switch mid-stroke)", () => {
    const { ev, results, router } = setup();
    ev("pointerdown");
    ev("gotpointercapture");
    ev("pointermove", { clientX: 150 });
    router.finish();
    ev("pointermove", { clientX: 170 }); // ignored: the stroke is over
    ev("pointerup", { buttons: 0 });
    router.finish(); // nothing in progress: no-op
    expect(results).toEqual([{ committed: true, opIds: ["op2"], pointerType: "mouse" }]);
  });

  it("a lost pointerup doesn't join two strokes: a buttonless move or a new press ends it", () => {
    const { ev, results } = setup();
    ev("pointerdown");
    ev("pointermove", { clientX: 150 });
    ev("pointermove", { clientX: 160, buttons: 0 }); // released outside; no pointerup came
    ev("pointerdown", { clientX: 400 });
    ev("pointermove", { clientX: 450 });
    ev("pointerdown", { clientX: 600 }); // pressed again: the previous up was lost too
    ev("pointermove", { clientX: 650 });
    ev("pointerup", { buttons: 0 });
    expect(results.map((r) => [r.committed, r.opIds?.[0], r.recovered])).toEqual([
      [true, "op2", "missed-pointerup"],
      [true, "op2", "missed-pointerup"],
      [true, "op2", undefined],
    ]);
  });

  it("a touch stroke whose pointerup was lost ends when the next first finger goes down", () => {
    const { ev, results } = setup();
    const touch = { pointerType: "touch", pressure: 0.5 };
    ev("pointerdown", { ...touch, pointerId: 7 });
    ev("pointermove", { ...touch, pointerId: 7, clientX: 150 });
    // Lifted over a toolbar: no pointerup reached the canvas.
    ev("pointerdown", { ...touch, pointerId: 8, clientX: 400 }); // primary: no finger is down
    ev("pointermove", { ...touch, pointerId: 8, clientX: 450 });
    ev("pointerup", { ...touch, pointerId: 8, clientX: 450, buttons: 0 });
    expect(results.map((r) => [r.committed, r.recovered])).toEqual([
      [true, "missed-pointerup"],
      [true, undefined],
    ]);
  });

  it("a second finger (not primary) never ends or joins the first finger's stroke", () => {
    const { ev, results } = setup();
    const touch = { pointerType: "touch", pressure: 0.5 };
    ev("pointerdown", { ...touch, pointerId: 7 });
    ev("pointerdown", { ...touch, pointerId: 8, isPrimary: false, clientX: 400 });
    ev("pointermove", { ...touch, pointerId: 8, isPrimary: false, clientX: 450 });
    ev("pointermove", { ...touch, pointerId: 7, clientX: 150 });
    ev("pointerup", { ...touch, pointerId: 7, clientX: 150, buttons: 0 });
    expect(results).toEqual([{ committed: true, opIds: ["op2"], pointerType: "touch" }]);
  });

  it("commits back-to-back strokes", () => {
    const { stroke, results } = setup();
    for (let i = 0; i < 20; i++) stroke(i * 5);
    expect(results.filter((r) => r.committed)).toHaveLength(20);
  });
});
