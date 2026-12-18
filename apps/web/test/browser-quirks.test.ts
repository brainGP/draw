import { describe, expect, it } from "vitest";
import {
  lockPageGestures,
  readbackNoise,
  releaseCanvas,
  roundRectPath,
} from "@/lib/drawing/browser-quirks";
import {
  drawTail,
  predictInkEnabled,
  tailAllowed,
  tailStyle,
  TAIL_MAX_STABILIZATION,
} from "@/lib/drawing/predicted-ink";
import { blank } from "@/lib/drawing/image-import";
import type { BrushParams } from "@drawtogether/engine";

function fakeDoc() {
  const listeners = new Map<string, (e: Event) => void>();
  return {
    listeners,
    documentElement: { style: { overscrollBehavior: "" } },
    body: { style: { overscrollBehavior: "contain" } },
    addEventListener: (t: string, fn: (e: Event) => void) => listeners.set(t, fn),
    removeEventListener: (t: string) => listeners.delete(t),
  };
}

describe("lockPageGestures", () => {
  it("cancels Safari's page pinch and turns off pull to refresh, then puts things back", () => {
    const doc = fakeDoc();
    const undo = lockPageGestures(doc);
    expect([...doc.listeners.keys()]).toEqual(["gesturestart", "gesturechange", "gestureend"]);
    expect(doc.documentElement.style.overscrollBehavior).toBe("none");
    expect(doc.body.style.overscrollBehavior).toBe("none");
    let prevented = false;
    doc.listeners.get("gesturestart")!({
      cancelable: true,
      preventDefault: () => (prevented = true),
    } as unknown as Event);
    expect(prevented).toBe(true);
    undo();
    expect(doc.listeners.size).toBe(0);
    expect(doc.documentElement.style.overscrollBehavior).toBe("");
    expect(doc.body.style.overscrollBehavior).toBe("contain");
  });

  it("does nothing without a document (server render)", () => {
    expect(() => lockPageGestures(null)()).not.toThrow();
  });
});

describe("readbackNoise", () => {
  it("allows a little pixel noise in Brave only", () => {
    expect(readbackNoise({ brave: {} })).toBe(2);
    expect(readbackNoise({ userAgent: "Safari" })).toBe(0);
    expect(readbackNoise(undefined)).toBe(0);
  });

  it("lets a noisy but invisible image piece count as blank", () => {
    const px = new Uint8ClampedArray(4 * 4 * 4);
    px[3] = 1; // farbled alpha
    expect(blank(px, 4, 0, 0, 4, 4)).toBe(false);
    expect(blank(px, 4, 0, 0, 4, 4, readbackNoise({ brave: {} }))).toBe(true);
    px[7] = 40; // real content stays content
    expect(blank(px, 4, 0, 0, 4, 4, 2)).toBe(false);
  });
});

describe("roundRectPath and releaseCanvas", () => {
  it("falls back to arcs where roundRect is missing (older Safari and Firefox)", () => {
    const calls: string[] = [];
    const ctx = {
      moveTo: () => calls.push("moveTo"),
      arcTo: () => calls.push("arcTo"),
      closePath: () => calls.push("closePath"),
    };
    roundRectPath(ctx, 0, 0, 100, 20, 50);
    expect(calls).toEqual(["moveTo", "arcTo", "arcTo", "arcTo", "arcTo", "closePath"]);
    const native: number[][] = [];
    roundRectPath({ ...ctx, roundRect: (...a: number[]) => native.push(a) }, 1, 2, 3, 4, 5);
    expect(native).toEqual([[1, 2, 3, 4, 5]]);
  });

  it("shrinks a canvas to nothing", () => {
    const c = { width: 4096, height: 4096 };
    releaseCanvas(c);
    expect(c).toEqual({ width: 0, height: 0 });
    expect(() => releaseCanvas(null)).not.toThrow();
  });
});

function brush(p: Partial<BrushParams> = {}): BrushParams {
  return {
    eraser: false,
    stabilization: 0,
    opacity: 1,
    hardness: 1,
    ...p,
    dynamics: { blend: undefined, ...(p.dynamics ?? {}) },
  } as unknown as BrushParams;
}

describe("predicted ink", () => {
  it("is on unless switched off, also when storage is blocked", () => {
    expect(predictInkEnabled(null)).toBe(true);
    expect(predictInkEnabled({ getItem: () => null })).toBe(true);
    expect(predictInkEnabled({ getItem: () => "off" })).toBe(false);
    expect(
      predictInkEnabled({
        getItem: () => {
          throw new Error("SecurityError");
        },
      }),
    ).toBe(true);
  });

  it("is shown for ordinary brushes with the default line smoothing, not for erasers, blends or strong smoothing", () => {
    expect(tailAllowed(brush(), 0.4)).toBe(true); // default smoothing 0.4 → 0.12
    expect(tailAllowed(brush({ stabilization: TAIL_MAX_STABILIZATION }), 0)).toBe(true);
    expect(tailAllowed(brush({ stabilization: 0.3 }), 0)).toBe(false);
    expect(tailAllowed(brush(), 1)).toBe(false); // smoothing 1 → 0.3
    expect(tailAllowed(brush({ eraser: true }), 0)).toBe(false);
    expect(
      tailAllowed(brush({ dynamics: { blend: { length: 100 } } } as Partial<BrushParams>), 0),
    ).toBe(false);
  });

  it("uses the stroke colour, lighter for soft brushes", () => {
    expect(tailStyle(0xff8000, { opacity: 1, hardness: 1 })).toBe("rgba(255, 128, 0, 0.900)");
    expect(tailStyle(0x000000, { opacity: 1, hardness: 0.2 })).toBe("rgba(0, 0, 0, 0.550)");
    expect(tailStyle(0x000000, { opacity: 0.05, hardness: 1 })).toBe("rgba(0, 0, 0, 0.150)");
  });

  it("draws one line from the last dab through the pen to the predicted point", () => {
    const calls: unknown[][] = [];
    const ctx = {
      lineWidth: 0,
      lineCap: "butt",
      lineJoin: "miter",
      strokeStyle: "",
      setTransform: (...a: number[]) => calls.push(["setTransform", ...a]),
      beginPath: () => calls.push(["beginPath"]),
      moveTo: (x: number, y: number) => calls.push(["moveTo", x, y]),
      lineTo: (x: number, y: number) => calls.push(["lineTo", x, y]),
      stroke: () => calls.push(["stroke"]),
    };
    const p = (x: number, y: number) => ({ x, y });
    expect(drawTail(ctx as never, 2, p(10, 10), 6, p(14, 10), p(20, 10), "red")).toBe(true);
    expect(calls).toEqual([
      ["setTransform", 2, 0, 0, 2, 0, 0],
      ["beginPath"],
      ["moveTo", 10, 10],
      ["lineTo", 14, 10],
      ["lineTo", 20, 10],
      ["stroke"],
    ]);
    expect(ctx.lineWidth).toBe(6);
    expect(ctx.lineCap).toBe("round");
    calls.length = 0;
    // Nothing between the ink and the pen: nothing drawn.
    expect(drawTail(ctx as never, 2, p(10, 10), 6, p(10.2, 10), p(10, 10.1), "red")).toBe(false);
    expect(calls).toEqual([]);
  });
});
