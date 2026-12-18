import { describe, expect, it } from "vitest";
import { InputRouter, type StrokeResult } from "../src/input/router";
import type { BrushTool } from "../src/tools/brush-tool";
import type { Renderer } from "../src/render/renderer";

/**
 * The router against a fake element (Node, no DOM). Pointer capture events are delivered by
 * hand, in the order browsers can deliver them.
 */
type Handler = (e: unknown) => void;

function setup() {
  const handlers = new Map<string, Handler>();
  const captured = new Set<number>();
  const el = {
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
  const tool = {
    input: new Float64Array(7),
    begin: () => {
      active = true;
      n = 0;
      return true;
    },
    moveInput: () => {
      n++;
    },
    move: () => {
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
  return { ev, stroke, results, router, captures: () => captures };
}

describe("InputRouter: discards and late signals", () => {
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
