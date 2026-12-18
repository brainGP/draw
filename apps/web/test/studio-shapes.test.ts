import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Engine from "@drawtogether/engine";
import * as Y from "yjs";
import { Studio, type StudioState } from "@/lib/drawing/studio";

/** Real Studio handlers + real YDocStore/transform code. Only browser/GPU resources are fake. */
type HarnessStudio = {
  bindGestures(canvas: HTMLCanvasElement): void;
  set(state: Partial<StudioState>): void;
  enterRecovery(reason: string): void;
};
const resources: { store: Engine.YDocStore; studio: Studio }[] = [];
let windowHandlers: Map<string, (event: PointerEvent) => void>;

beforeEach(() => {
  windowHandlers = new Map();
  vi.stubGlobal("window", {
    addEventListener: (name: string, handler: (event: PointerEvent) => void) =>
      windowHandlers.set(name, handler),
    removeEventListener: vi.fn(),
  });
  vi.stubGlobal(
    "requestAnimationFrame",
    vi.fn(() => 1),
  );
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
});
afterEach(async () => {
  for (const { studio } of resources.splice(0)) await studio.dispose();
  vi.unstubAllGlobals();
});

function setup() {
  const handlers = new Map<string, (event: PointerEvent) => void>();
  const canvas = {
    style: {},
    addEventListener: (name: string, handler: (event: PointerEvent) => void) =>
      handlers.set(name, handler),
    removeEventListener: vi.fn(),
    setPointerCapture: vi.fn(),
    getBoundingClientRect: () => ({ left: 0, top: 0 }),
  } as unknown as HTMLCanvasElement;
  const store = new Engine.YDocStore(new Y.Doc());
  store.initialize(
    { width: 800, height: 600, background: { color: 0xffffff, transparent: false }, createdAt: 1 },
    { name: "Layer 1", createdBy: "user" },
  );
  const layer = store.layers()[0].id;
  const studio = new Studio({
    project: { id: "test", role: "owner", canvasWidth: 800, canvasHeight: 600 } as never,
    userId: "user",
    serverSave: false,
  });
  const renderer = {
    camera: { scale: 1, tx: 0, ty: 0, rotation: 0, flipX: false },
    renderOps: async () => null,
    setActiveLayer: vi.fn(),
    setHiddenOps: vi.fn(),
    whenIdle: async () => {},
  };
  Object.assign(studio, { engine: Engine, store, renderer, canvas });
  const internal = studio as unknown as HarnessStudio;
  internal.set({ status: "ready", tool: "shape", activeLayerId: layer, blocked: null });
  internal.bindGestures(canvas);
  resources.push({ studio, store });
  const fire = (type: string, x: number, y: number, extra: Record<string, unknown> = {}) => {
    handlers.get(type)?.({
      type,
      clientX: x,
      clientY: y,
      pointerId: 1,
      pointerType: "mouse",
      button: 0,
      isPrimary: true,
      target: canvas,
      preventDefault() {},
      ...extra,
    } as unknown as PointerEvent);
  };
  const draw = (extra: Record<string, unknown> = {}) => {
    fire("pointerdown", 20, 20, extra);
    fire("pointermove", 100, 100, extra);
    fire("pointerup", 100, 100, extra);
  };
  return { studio, store, layer, internal, fire, draw, renderer };
}

describe("Studio shapes", () => {
  it("the first rapid short line commits at high zoom without move events or animation frames", () => {
    for (const pointerType of ["mouse", "pen", "touch"]) {
      const t = setup();
      t.renderer.camera.scale = 4;
      // A 1 CSS px drag = 0.25 canvas px. No RAF or intermediate move is delivered.
      t.fire("pointerdown", 80, 80, { pointerType });
      t.fire("pointerup", 81, 80, { pointerType });
      expect(t.store.ops(t.layer)).toHaveLength(1);
      expect(t.studio.getState().tool).toBe("shape");
    }
  });
  it("draws consecutive shapes without tool switches; Select picks only the latest one", () => {
    const t = setup();
    for (let i = 0; i < 3; i++) {
      t.fire("pointerdown", 20 + i * 30, 20);
      t.fire("pointerup", 100 + i * 30, 80);
      expect(t.studio.getState().tool).toBe("shape");
      expect(t.studio.getState().selection).toBeNull();
    }
    const drawn = t.store.ops(t.layer);
    expect(drawn).toHaveLength(3);
    t.studio.setTool("select");
    expect(t.studio.getState().selection?.count).toBe(1);
    t.studio.deleteSelection();
    expect(t.store.ops(t.layer)).toEqual(drawn.slice(0, 2));
    t.studio.undo();
    expect(t.store.ops(t.layer)).toEqual(drawn);
  });

  it("defaults to Line; Select picks horizontal and vertical lines after release", () => {
    for (const end of [
      [100, 20],
      [20, 100],
    ]) {
      const t = setup();
      expect(t.studio.getState().shapeKind).toBe("line");
      t.fire("pointerdown", 20, 20);
      t.fire("pointerup", end[0], end[1]);
      expect(t.store.ops(t.layer)).toHaveLength(1);
      expect(t.studio.getState().tool).toBe("shape");
      t.studio.setTool("select");
      expect(t.studio.getState().selection?.count).toBe(1);
    }
  });

  it("width changes remain separate from brush size and invalid input cannot corrupt width", () => {
    const t = setup();
    const size = t.studio.getState().size;
    t.studio.setShape({ shapeWidth: 8 });
    t.studio.setShape({ shapeWidth: NaN });
    expect(t.studio.getState().shapeWidth).toBe(8);
    expect(t.studio.getState().size).toBe(size);
    t.draw();
    expect((t.store.ops(t.layer)[0] as Engine.ShapeOp).bbox[2]).toBeGreaterThan(80);
  });

  for (const result of ["painted", "transparent", "failed", "no-context"] as const) {
    it(`preview handoff (${result}) keeps artwork visible and the new shape selected`, async () => {
      const frames = new Map<number, FrameRequestCallback>();
      let next = 0;
      vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
        frames.set(++next, cb);
        return next;
      });
      vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
      const flush = () => {
        for (const [id, callback] of [...frames]) {
          frames.delete(id);
          callback(0);
        }
      };
      const calls: string[] = [];
      const ctx = new Proxy(
        {},
        { get: (_target, key) => (key === "drawImage" ? () => calls.push("draw") : () => {}) },
      );
      const previewCanvas = { width: 0, height: 0, getContext: () => ctx };
      vi.stubGlobal("document", { createElement: () => previewCanvas });
      vi.stubGlobal(
        "ImageData",
        class {
          constructor(public data: Uint8ClampedArray) {}
        },
      );
      const t = setup();
      const overlay = {
        width: 800,
        height: 600,
        clientWidth: 800,
        clientHeight: 600,
        getContext: () => (result === "no-context" ? null : ctx),
      } as unknown as HTMLCanvasElement;
      t.studio.setOverlay(overlay);
      let resolve!: (value: unknown) => void;
      let reject!: (reason: Error) => void;
      const gate = new Promise((r, j) => {
        resolve = r;
        reject = j;
      });
      t.renderer.renderOps = () => gate as never;
      t.renderer.setHiddenOps = vi.fn(() => calls.push("hide"));
      t.draw();
      t.studio.setTool("select");
      flush(); // no preview has finished; original op remains in the renderer
      expect(t.renderer.setHiddenOps).not.toHaveBeenCalled();
      expect(t.studio.getState().selection?.count).toBe(1);
      if (result === "failed") reject(new Error("GPU preview failed"));
      else
        resolve({
          x: 0,
          y: 0,
          w: 1,
          h: 1,
          data: Uint8Array.of(0, 0, 0, result === "transparent" ? 0 : 255),
        });
      await new Promise<void>((done) => queueMicrotask(done));
      await new Promise<void>((done) => queueMicrotask(done));
      expect(t.renderer.setHiddenOps).not.toHaveBeenCalled();
      flush();
      if (result === "painted") {
        expect(calls).toEqual(["draw", "hide"]);
      } else {
        expect(calls).not.toContain("hide");
      }
      expect(t.store.ops(t.layer)).toHaveLength(1);
      expect(t.studio.getState().selection?.count).toBe(1);
    });
  }

  it("an older selection frame cannot erase the next shape preview", () => {
    const frames = new Map<number, FrameRequestCallback>();
    let next = 0;
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      frames.set(++next, cb);
      return next;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
    const clear = vi.fn();
    const fill = vi.fn();
    const ctx = new Proxy(
      {},
      { get: (_target, key) => (key === "clearRect" ? clear : key === "fill" ? fill : () => {}) },
    );
    const t = setup();
    t.studio.setOverlay({
      width: 800,
      height: 600,
      clientWidth: 800,
      clientHeight: 600,
      getContext: () => ctx,
    } as unknown as HTMLCanvasElement);
    t.draw();
    t.studio.setTool("select"); // schedules a selection frame
    t.studio.setTool("shape");
    t.fire("pointerdown", 30, 40);
    t.fire("pointermove", 100, 120); // a newer shape owns the shared overlay now
    clear.mockClear();
    for (const [id, callback] of [...frames]) {
      frames.delete(id);
      callback(0);
    }
    expect(clear).toHaveBeenCalledTimes(1); // the shape preview clears, the older selection does not
    expect(fill).toHaveBeenCalledTimes(1);
    expect(t.store.ops(t.layer)).toHaveLength(1); // the second shape is still transient
  });

  for (const pointerType of ["mouse", "pen", "touch"]) {
    it(`${pointerType}: commits once on release; Select exposes transform handles`, async () => {
      const t = setup();
      t.fire("pointerdown", 20, 20, { pointerType });
      t.fire("pointermove", 100, 100, { pointerType });
      expect(t.store.ops(t.layer)).toEqual([]);
      t.fire("pointerup", 100, 100, { pointerType });
      expect(t.store.ops(t.layer)).toHaveLength(1);
      expect(t.studio.getState().tool).toBe("shape");
      t.studio.setTool("select");
      expect(t.studio.getState().selection?.count).toBe(1);
      const original = t.store.ops(t.layer)[0];
      t.studio.nudgeSelection(20, 10);
      t.studio.rotateSelection(90);
      await t.studio.commitSelection();
      expect(t.store.ops(t.layer)[0]).not.toEqual(original);
      t.studio.undo();
      expect(t.store.ops(t.layer)).toEqual([original]);
      t.studio.undo();
      expect(t.store.ops(t.layer)).toEqual([]);
      t.studio.redo();
      expect(t.store.ops(t.layer)).toEqual([original]);
    });
  }

  for (const event of ["pointercancel", "lostpointercapture"]) {
    it(`${event} cancels without writing an operation`, () => {
      const t = setup();
      t.fire("pointerdown", 20, 20);
      t.fire("pointermove", 100, 100);
      t.fire(event, 100, 100);
      t.fire("pointerup", 100, 100);
      expect(t.store.ops(t.layer)).toEqual([]);
    });
  }

  it("another pointer cannot move or finish the active shape", () => {
    const t = setup();
    t.fire("pointerdown", 20, 20);
    t.fire("pointermove", 100, 100);
    t.fire("pointerup", 400, 400, { pointerId: 2 });
    expect(t.store.ops(t.layer)).toEqual([]);
    t.fire("pointerup", 100, 100);
    expect(t.store.ops(t.layer)).toHaveLength(1);
  });

  it("a release outside the canvas cancels if pointer capture was unavailable", () => {
    const t = setup();
    t.fire("pointerdown", 20, 20);
    t.fire("pointermove", 100, 100);
    windowHandlers.get("pointerup")?.({ pointerId: 1, target: {} } as PointerEvent);
    t.fire("pointerup", 100, 100);
    expect(t.store.ops(t.layer)).toEqual([]);
  });

  it("a click without a drag and a pen barrel button do not add shapes", () => {
    const t = setup();
    t.fire("pointerdown", 20, 20);
    t.fire("pointerup", 20, 20);
    t.draw({ pointerType: "pen", button: 2 });
    expect(t.store.ops(t.layer)).toEqual([]);
  });

  it("recovery preserves stored bytes and prevents a late release from committing", () => {
    const t = setup();
    const bytes = Y.encodeStateAsUpdate(t.store.doc);
    t.fire("pointerdown", 20, 20);
    t.fire("pointermove", 100, 100);
    t.internal.enterRecovery("Needs recovery");
    t.fire("pointerup", 100, 100);
    expect(Y.encodeStateAsUpdate(t.store.doc)).toEqual(bytes);
  });

  it("changing layer, tool or shape settings cancels an unfinished shape", () => {
    for (const change of ["layer", "tool", "settings"]) {
      const t = setup();
      t.fire("pointerdown", 20, 20);
      t.fire("pointermove", 100, 100);
      if (change === "layer") t.studio.setActiveLayer(null);
      if (change === "tool") t.studio.setTool("hand");
      if (change === "settings") t.studio.setShape({ shapeKind: "triangle" });
      t.fire("pointerup", 100, 100);
      expect(t.store.ops(t.layer)).toEqual([]);
    }
  });

  it("pinch cancels the first finger's shape", () => {
    const t = setup();
    t.fire("pointerdown", 20, 20, { pointerType: "touch" });
    t.fire("pointermove", 100, 100, { pointerType: "touch" });
    t.fire("pointerdown", 200, 100, { pointerType: "touch", pointerId: 2, isPrimary: false });
    t.fire("pointerup", 100, 100, { pointerType: "touch" });
    expect(t.store.ops(t.layer)).toEqual([]);
  });

  it("read-only and locked layers reject shape drawing", () => {
    const t = setup();
    t.internal.set({ readOnly: true });
    t.draw();
    expect(t.store.ops(t.layer)).toEqual([]);
    t.internal.set({ readOnly: false });
    t.store.transact("local", (tx) => tx.updateLayer(t.layer, { locked: true }));
    t.draw();
    expect(t.store.ops(t.layer)).toEqual([]);
  });
});
