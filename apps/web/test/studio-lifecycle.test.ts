import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The workspace studio must survive React's development double mount (Strict Mode):
 * start → dispose → start on the same instance has to end "ready", with exactly one live
 * set of engine resources. Before the fix the second start saw the first dispose and stopped,
 * leaving the canvas on "Opening your canvas…".
 *
 * The engine is replaced by small fakes: this tests the studio's lifecycle, not WebGL.
 */

type Deferred<T> = { promise: Promise<T>; resolve: (v: T) => void };
const deferred = <T>(): Deferred<T> => {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
};

const live = { persistence: 0, renderer: 0, router: 0, store: 0 };
let loadGate: Deferred<"empty"> | null = null;
let flushGate: Deferred<boolean> | null = null;
const opened: number[] = [];

vi.mock("@drawtogether/engine", () => {
  class FakeStore {
    doc = {};
    meta = { width: 800, height: 600 };
    readOnly = false;
    private layerList = [] as { id: string; visible: boolean; locked: boolean }[];
    constructor() {
      live.store++;
    }
    initialize() {
      this.layerList = [{ id: "L1", visible: true, locked: false }];
    }
    layers() {
      return this.layerList;
    }
    layer(id: string) {
      return this.layerList.find((l) => l.id === id);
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
    destroy() {
      live.store--;
    }
  }
  class LocalPersistence {
    status = "saved";
    loaded: Promise<string>;
    constructor() {
      live.persistence++;
      opened.push(Date.now());
      this.loaded = loadGate ? loadGate.promise : Promise.resolve("empty");
    }
    onStatus() {
      return () => {};
    }
    onSaved() {
      return () => {};
    }
    flush() {
      return flushGate ? flushGate.promise : Promise.resolve(true);
    }
    destroy() {
      live.persistence--;
      return Promise.resolve();
    }
  }
  class Renderer {
    camera = { scale: 1, tx: 0, ty: 0, rotation: 0 };
    viewport = { cssW: 1000, cssH: 800, dpr: 1 };
    constructor() {
      live.renderer++;
    }
    setActiveLayer() {}
    setCamera() {}
    resize() {}
    snapshot() {
      return null;
    }
    destroy() {
      live.renderer--;
    }
  }
  class InputRouter {
    constructor() {
      live.router++;
    }
    cancel() {}
    destroy() {
      live.router--;
    }
  }
  class BrushTool {
    color = 0;
    layerId: string | null = null;
    brush: unknown = null;
  }
  const preset = { id: "ink", kind: "paint", params: { size: 8, opacity: 1 } };
  return {
    BRUSH_PRESETS: [preset, { id: "eraser", kind: "erase", params: { size: 20, opacity: 1 } }],
    brushPreset: () => preset,
    prepareBrush: async (p: unknown) => ({ hash: "h", params: p }),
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
    fitCamera: () => ({ scale: 1, tx: 0, ty: 0, rotation: 0 }),
    panBy: (c: object) => c,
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

const fakeCanvas = () =>
  ({
    addEventListener() {},
    removeEventListener() {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 800 }),
  }) as unknown as HTMLCanvasElement;

beforeEach(() => {
  Object.assign(live, { persistence: 0, renderer: 0, router: 0, store: 0 });
  loadGate = null;
  flushGate = null;
  opened.length = 0;
  vi.stubGlobal("window", { addEventListener() {}, removeEventListener() {} });
});
afterEach(() => vi.unstubAllGlobals());

describe("Studio lifecycle (React Strict Mode double mount)", () => {
  it("start → dispose → start ends ready with one live set of resources", async () => {
    const studio = new Studio({ project, userId: "u1", serverSave: false });
    const canvas = fakeCanvas();
    const first = studio.start(canvas);
    const disposing = studio.dispose();
    const second = studio.start(canvas);
    await Promise.all([first, disposing, second]);
    expect(studio.getState().status).toBe("ready");
    expect(live).toEqual({ persistence: 1, renderer: 1, router: 1, store: 1 });
    await studio.dispose();
    expect(live).toEqual({ persistence: 0, renderer: 0, router: 0, store: 0 });
  });

  it("a dispose that lands while the drawing is loading doesn't break the next run", async () => {
    loadGate = deferred();
    const studio = new Studio({ project, userId: "u1", serverSave: false });
    const canvas = fakeCanvas();
    const first = studio.start(canvas);
    // Let the first run get as far as waiting for the local drawing.
    await vi.waitFor(() => expect(live.persistence).toBe(1));
    const disposing = studio.dispose();
    const second = studio.start(canvas);
    loadGate.resolve("empty");
    await Promise.all([first, disposing, second]);
    expect(studio.getState().status).toBe("ready");
    expect(live).toEqual({ persistence: 1, renderer: 1, router: 1, store: 1 });
  });

  it("a restart waits for the previous run's last save before reading the drawing", async () => {
    const studio = new Studio({ project, userId: "u1", serverSave: false });
    const canvas = fakeCanvas();
    await studio.start(canvas);
    expect(opened).toHaveLength(1);
    flushGate = deferred();
    const disposing = studio.dispose();
    const second = studio.start(canvas);
    // The old run is still saving: the new run must not open storage yet.
    await new Promise((r) => setTimeout(r, 20));
    expect(opened).toHaveLength(1);
    flushGate.resolve(true);
    await Promise.all([disposing, second]);
    expect(opened).toHaveLength(2);
    expect(studio.getState().status).toBe("ready");
    expect(live).toEqual({ persistence: 1, renderer: 1, router: 1, store: 1 });
  });
});
