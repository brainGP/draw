import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Touch gestures on the workspace canvas, through the studio's own event handlers.
 *
 * The bug this guards: on a phone, after a pinch, one finger kept zooming instead of drawing.
 * Cancelling the first finger's stroke for the pinch released that finger's pointer capture,
 * so when it lifted over a toolbar its pointerup never reached the canvas. The finger stayed
 * listed, the next single finger counted as the second finger of a pinch and zoomed against
 * the lost point (a long way, when it landed near it), and every lift left it listed again.
 *
 * The engine is replaced by fakes (no WebGL) except its camera math, which is the real one.
 */

type Handler = (e: unknown) => void;
const accepts: ((e: PointerEvent) => boolean)[] = [];
const cancels: string[] = [];

vi.mock("@drawtogether/engine", async (original) => {
  const real = await original<typeof import("@drawtogether/engine")>();
  class FakeStore {
    doc = {};
    meta = { width: 800, height: 600 };
    readOnly = false;
    transact = vi.fn();
    initialize() {}
    layers() {
      return [{ id: "L1", visible: true, locked: false }];
    }
    layer() {
      return { id: "L1", visible: true, locked: false };
    }
    ops() {
      return [];
    }
    on() {
      return () => {};
    }
    canUndo() {
      return false;
    }
    canRedo() {
      return false;
    }
    destroy() {}
  }
  class LocalPersistence {
    status = "saved";
    loaded = Promise.resolve("empty");
    onStatus() {
      return () => {};
    }
    onSaved() {
      return () => {};
    }
    flush() {
      return Promise.resolve(true);
    }
    destroy() {
      return Promise.resolve();
    }
  }
  class Renderer {
    camera = { scale: 1, tx: 0, ty: 0, rotation: 0, flipX: false };
    viewport = { cssW: 1000, cssH: 800, dpr: 1 };
    setActiveLayer() {}
    setCamera(c: typeof this.camera) {
      this.camera = c;
    }
    resize() {}
    snapshot() {
      return null;
    }
    whenIdle() {
      return Promise.resolve();
    }
    destroy() {}
  }
  class InputRouter {
    constructor(_el: unknown, opts: { accept: (e: PointerEvent) => boolean }) {
      accepts.push(opts.accept);
    }
    cancel(reason: string) {
      cancels.push(reason);
    }
    destroy() {}
  }
  class BrushTool {
    color = 0;
    layerId: string | null = null;
    brush: unknown = null;
    cancel = vi.fn();
  }
  const preset = { id: "ink", kind: "paint", params: { size: 8, opacity: 1 } };
  return {
    ...real,
    BRUSH_PRESETS: [preset, { id: "eraser", kind: "erase", params: { size: 20, opacity: 1 } }],
    brushPreset: () => preset,
    prepareBrush: async (p: unknown) => ({ hash: "h", params: p }),
    inspectDocument: () => ({ status: "valid" }),
    classifyOp: () => ({ cls: "known" }),
    createDocStore: () => new FakeStore(),
    LocalPersistence,
    IndexedDbBlobStore: class {
      close() {}
    },
    Renderer,
    InputRouter,
    BrushTool,
    tierTileBudget: () => 100,
    observeViewport: () => () => {},
  };
});

const { Studio } = await import("@/lib/drawing/studio");

const project = {
  id: "p1",
  name: "Test",
  role: "owner",
  canvasWidth: 800,
  canvasHeight: 600,
  backgroundColor: "#ffffff",
  backgroundTransparent: false,
  thumbnailUrl: "/thumb",
  drawingStartedAt: null,
  roomId: null,
} as never;

let winHandlers: Map<string, Handler[]>;

function setup() {
  const handlers = new Map<string, Handler[]>();
  const captured = new Set<number>();
  const canvas = {
    style: {},
    addEventListener: (t: string, h: Handler) => handlers.set(t, [...(handlers.get(t) ?? []), h]),
    removeEventListener: () => {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 800 }),
    setPointerCapture: (id: number) => captured.add(id),
    releasePointerCapture: (id: number) => captured.delete(id),
    hasPointerCapture: (id: number) => captured.has(id),
  };
  const touch = (id: number, x: number, y: number, extra: Record<string, unknown> = {}) => ({
    pointerId: id,
    pointerType: "touch",
    isPrimary: false,
    button: 0,
    buttons: 1,
    clientX: x,
    clientY: y,
    target: canvas,
    preventDefault() {},
    ...extra,
  });
  /** What the browser does for a pointerdown on the canvas: the router asks first. */
  const down = (id: number, x: number, y: number, primary = false) => {
    const e = touch(id, x, y, { isPrimary: primary, type: "pointerdown" });
    const accepted = accepts.at(-1)!(e as unknown as PointerEvent);
    for (const h of handlers.get("pointerdown") ?? []) h(e);
    return accepted;
  };
  const move = (id: number, x: number, y: number) => {
    for (const h of handlers.get("pointermove") ?? []) h(touch(id, x, y, { type: "pointermove" }));
  };
  /** A pointerup on the canvas (it bubbles to the window too). */
  const up = (id: number, x: number, y: number, type = "pointerup") => {
    const e = touch(id, x, y, { type, buttons: 0 });
    for (const h of handlers.get(type) ?? []) h(e);
    for (const h of winHandlers.get(type) ?? []) h(e);
  };
  /** A pointerup that lands on something else (a toolbar above the canvas). */
  const upElsewhere = (id: number, x: number, y: number) => {
    const e = touch(id, x, y, { type: "pointerup", buttons: 0, target: {} });
    for (const h of winHandlers.get("pointerup") ?? []) h(e);
  };
  const touchEnd = (remaining: number) => {
    for (const h of handlers.get("touchend") ?? []) h({ targetTouches: { length: remaining } });
  };
  const pen = (id: number) => {
    const e = touch(id, 100, 100, {
      pointerType: "pen",
      isPrimary: true,
      pressure: 0.01,
      type: "pointerdown",
    });
    const accepted = accepts.at(-1)!(e as unknown as PointerEvent);
    for (const h of handlers.get("pointerdown") ?? []) h(e);
    const release = { ...e, type: "pointerup", buttons: 0, pressure: 0 };
    for (const h of handlers.get("pointerup") ?? []) h(release);
    return accepted;
  };
  return { canvas, down, move, up, upElsewhere, touchEnd, captured, pen };
}

beforeEach(() => {
  accepts.length = 0;
  cancels.length = 0;
  winHandlers = new Map();
  vi.stubGlobal("window", {
    addEventListener: (t: string, h: Handler) =>
      winHandlers.set(t, [...(winHandlers.get(t) ?? []), h]),
    removeEventListener: () => {},
  });
  vi.stubGlobal(
    "requestAnimationFrame",
    vi.fn(() => 1),
  );
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
});
afterEach(() => vi.unstubAllGlobals());

async function started() {
  const studio = new Studio({ project, userId: "u1", serverSave: false });
  const t = setup();
  await studio.start(t.canvas as unknown as HTMLCanvasElement);
  studio.setTool("brush");
  const camera = () => studio.internals.renderer!.camera;
  return { studio, camera, ...t };
}

/** A pinch: two fingers spread apart, zooming in. */
function pinch(t: Awaited<ReturnType<typeof started>>) {
  t.down(1, 400, 400, true);
  t.down(2, 500, 400);
  t.move(2, 700, 400);
  expect(t.camera().scale).toBeCloseTo(3);
}

describe("touch: one finger draws again after a pinch", () => {
  it("after pen input, fingers navigate rather than paint and two-finger pinch remains available", async () => {
    const t = await started();
    try {
      expect(t.pen(9)).toBe(true);
      expect(t.down(1, 400, 400, true)).toBe(false);
      expect(t.down(2, 500, 400)).toBe(false);
      t.move(2, 700, 400);
      expect(t.camera().scale).toBeCloseTo(3);
      t.up(1, 400, 400);
      t.up(2, 700, 400);
      expect(t.down(3, 400, 400, true)).toBe(false);
      t.up(3, 400, 400);
      expect(t.pen(10)).toBe(true);
    } finally {
      await t.studio.dispose();
    }
  });

  it("a finger lifted over a toolbar during the pinch is forgotten", async () => {
    const t = await started();
    pinch(t);
    t.upElsewhere(1, 400, 40); // its capture was released for the pinch; lifted over the top bar
    t.up(2, 700, 400);
    const cam = t.camera();
    expect(t.down(3, 300, 300, true)).toBe(true); // the brush gets the finger
    t.move(3, 360, 340);
    expect(t.camera()).toEqual(cam); // and nothing zooms
    await t.studio.dispose();
  });

  it("a finger whose pointerup never came anywhere is dropped by the next first finger", async () => {
    const t = await started();
    pinch(t);
    t.up(2, 700, 400); // finger 1's pointerup is simply lost
    const cam = t.camera();
    expect(t.down(3, 410, 400, true)).toBe(true);
    t.move(3, 460, 420);
    expect(t.camera()).toEqual(cam);
    await t.studio.dispose();
  });

  it("once the window heard the lift, even a finger not marked primary draws", async () => {
    const t = await started();
    pinch(t);
    t.upElsewhere(1, 400, 40);
    t.up(2, 700, 400);
    // Not primary, so only the window-level listener can have forgotten finger 1.
    const cam = t.camera();
    expect(t.down(3, 402, 400)).toBe(true);
    t.move(3, 900, 400);
    expect(t.camera()).toEqual(cam);
    await t.studio.dispose();
  });

  it("pointercancel ends the pinch like a lift", async () => {
    const t = await started();
    pinch(t);
    t.up(1, 400, 400, "pointercancel");
    t.up(2, 700, 400, "pointercancel");
    expect(t.down(3, 300, 300, true)).toBe(true);
    await t.studio.dispose();
  });

  it("the canvas's last touch ending clears every finger still listed", async () => {
    const t = await started();
    pinch(t);
    t.touchEnd(0); // no pointerup at all for either finger, only the touch events
    const cam = t.camera();
    expect(t.down(3, 410, 400)).toBe(true); // even a finger not marked primary
    t.move(3, 900, 400);
    expect(t.camera()).toEqual(cam);
    await t.studio.dispose();
  });

  it("both fingers are captured for the pinch, so their lifts come back to the canvas", async () => {
    const t = await started();
    pinch(t);
    expect(cancels).toContain("pinch");
    expect([...t.captured].sort()).toEqual([1, 2]);
    await t.studio.dispose();
  });

  it("a third finger doesn't start a stroke or restart the pinch; lifting a pinch finger hands over", async () => {
    const t = await started();
    pinch(t);
    expect(t.down(3, 100, 100)).toBe(false);
    const cam = t.camera();
    t.up(1, 400, 400); // fingers 2 and 3 carry on from here, without a jump
    expect(t.camera()).toEqual(cam);
    t.move(3, 50, 100); // spreading 2 and 3 apart zooms in further
    expect(t.camera().scale).toBeGreaterThan(cam.scale);
    await t.studio.dispose();
  });
});

describe("turning the view", () => {
  it("a two-finger twist turns the view; the brush still draws where the finger is", async () => {
    const t = await started();
    t.down(1, 400, 400, true);
    t.down(2, 600, 400);
    t.move(2, 500, 500); // the pair turns 45° (and comes closer)
    const r = t.studio.getState().rotation;
    expect(r).toBeCloseTo((35 * Math.PI) / 180, 5); // 45° less the 10° dead zone
    expect(t.camera().rotation).toBeCloseTo(r, 9);
    t.up(1, 400, 400);
    t.up(2, 500, 500);
    expect(t.down(3, 300, 300, true)).toBe(true);
    await t.studio.dispose();
  });

  it("buttons and keys turn in 15° steps and straighten", async () => {
    const t = await started();
    t.studio.rotateBy(15);
    expect(t.studio.getState().rotation).toBeCloseTo(Math.PI / 12);
    t.studio.rotateBy(-15);
    t.studio.rotateBy(-15);
    expect(t.studio.getState().rotation).toBeCloseTo(-Math.PI / 12);
    // The middle of the view stays put while turning.
    const before = t.camera();
    t.studio.resetRotation();
    const after = t.camera();
    expect(after.rotation).toBe(0);
    const engine = await import("@drawtogether/engine");
    const mid = { x: 500, y: 400 };
    const a = engine.viewToCanvas(before, mid);
    const b = engine.viewToCanvas(after, mid);
    expect(b.x).toBeCloseTo(a.x);
    expect(b.y).toBeCloseTo(a.y);
    expect(t.studio.getState().rotation).toBe(0);
    await t.studio.dispose();
  });

  it("twenty-four turns of 15° make two full circles, kept in range", async () => {
    const t = await started();
    for (let i = 0; i < 25; i++) t.studio.rotateBy(15);
    expect(t.studio.getState().rotation).toBeCloseTo(Math.PI / 12);
    await t.studio.dispose();
  });
});
