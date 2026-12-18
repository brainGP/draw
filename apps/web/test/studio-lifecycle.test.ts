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
const imagePreparation = vi.hoisted(() => ({ prepare: vi.fn(), blob: vi.fn() }));
const editing = vi.hoisted(() => ({ transform: vi.fn(), fill: vi.fn() }));
vi.mock("@/lib/drawing/image-import", async (original) => ({
  ...(await original<typeof import("@/lib/drawing/image-import")>()),
  prepareImage: imagePreparation.prepare,
}));

vi.mock("@drawtogether/engine", () => {
  class FakeStore {
    doc = {};
    meta = { width: 800, height: 600 };
    readOnly = false;
    transact = vi.fn();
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
    ops() {
      return [{ id: "op", k: "shape", v: 1 }];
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
    whenIdle() {
      return Promise.resolve();
    }
    exportTiles(
      _scale: number,
      _tile: unknown,
      size: (s: { width: number; height: number }) => void,
    ) {
      size({ width: 800, height: 600 });
      return { width: 800, height: 600 };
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
    cancel = vi.fn();
  }
  const preset = { id: "ink", kind: "paint", params: { size: 8, opacity: 1 } };
  return {
    BRUSH_PRESETS: [preset, { id: "eraser", kind: "erase", params: { size: 20, opacity: 1 } }],
    brushPreset: () => preset,
    prepareBrush: async (p: unknown) => ({ hash: "h", params: p }),
    prepareBlob: imagePreparation.blob,
    inspectDocument: () => ({ status: "valid" }),
    classifyOp: () => ({ cls: "known" }),
    transformOps: editing.transform,
    floodMask: () => ({ mask: new Uint8Array(1), bounds: { x: 0, y: 0, w: 1, h: 1 } }),
    fillAlpha: () => ({ alpha: new Uint8Array(1), area: { x: 0, y: 0, w: 1, h: 1 } }),
    fillPixels: () => new Uint8Array(4),
    fillPieces: editing.fill,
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

type RendererStats = import("@drawtogether/engine").RendererStats;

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

it("publishes the final idle frame even inside the HUD throttle window", () => {
  const clock = vi.spyOn(performance, "now");
  const studio = new Studio({ project, userId: "u1", serverSave: false });
  const changed = vi.fn();
  const unsubscribe = studio.subscribePerf(changed);
  const frame = (idle: boolean, time: number) => {
    clock.mockReturnValue(time);
    (studio as unknown as { onPerfFrame(stats: RendererStats, gpu: string): void }).onPerfFrame(
      { idle } as RendererStats,
      "test GPU",
    );
  };
  try {
    frame(false, 1000);
    expect(changed).toHaveBeenCalledTimes(1);
    frame(false, 1050);
    expect(changed).toHaveBeenCalledTimes(1);
    frame(true, 1100); // renderer stops here: no later callback can correct a stale sample
    expect(changed).toHaveBeenCalledTimes(2);
    expect(studio.getPerf()?.stats.idle).toBe(true);
    frame(false, 1120);
    expect(studio.getPerf()?.stats.idle).toBe(false);
    frame(false, 1150);
    expect(changed).toHaveBeenCalledTimes(3);
    frame(false, 1300);
    expect(changed).toHaveBeenCalledTimes(4);
  } finally {
    unsubscribe();
    clock.mockRestore();
  }
});

beforeEach(() => {
  Object.assign(live, { persistence: 0, renderer: 0, router: 0, store: 0 });
  loadGate = null;
  flushGate = null;
  opened.length = 0;
  imagePreparation.prepare.mockReset();
  imagePreparation.blob.mockReset();
  editing.transform.mockReset();
  editing.fill.mockReset();
  vi.stubGlobal("window", { addEventListener() {}, removeEventListener() {} });
  vi.stubGlobal(
    "requestAnimationFrame",
    vi.fn(() => 1),
  );
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
});
afterEach(() => vi.unstubAllGlobals());

describe("Studio lifecycle (React Strict Mode double mount)", () => {
  describe.each(["selection", "duplicate", "fill"] as const)("deferred %s edit", (operation) => {
    it.each(["recovery", "restart"] as const)(
      "does not mutate either document after %s",
      async (transition) => {
        const studio = new Studio({ project, userId: "u1", serverSave: false });
        const canvas = fakeCanvas();
        await studio.start(canvas);
        const original = studio.internals.store!;
        const started = deferred<void>();
        const finished = deferred<object[]>();
        const prepare = operation === "fill" ? editing.fill : editing.transform;
        prepare.mockImplementationOnce(() => {
          started.resolve();
          return finished.promise;
        });
        if (operation !== "fill")
          Object.assign(studio, {
            session: {
              parts: [{ layerId: "L1", ids: new Set(["op"]), image: false, preview: null }],
              base: { x: 0, y: 0, w: 10, h: 10 },
              // Duplication first puts down an identity selection, then prepares its copies.
              m: operation === "duplicate" ? [1, 0, 0, 1, 0, 0] : [1, 0, 0, 1, 3, 4],
              history: [],
            },
          });
        const pending =
          operation === "selection"
            ? studio.commitSelection()
            : operation === "duplicate"
              ? studio.duplicateSelection()
              : studio.bucketFill({ x: 0, y: 0 });
        await started.promise; // Proves the operation reached its asynchronous preparation.
        if (transition === "recovery") {
          (studio as unknown as { enterRecovery(message: string): void }).enterRecovery(
            "Recovery required",
          );
        } else {
          await studio.dispose();
          await studio.start(canvas);
        }
        finished.resolve([{ oldId: "op", op: { id: "replacement" } }]);
        await pending;
        expect(original.transact).not.toHaveBeenCalled();
        expect(studio.internals.store!.transact).not.toHaveBeenCalled();
        if (transition === "recovery") expect(studio.getState().readOnly).toBe(true);
        else expect(studio.internals.store).not.toBe(original);
        await studio.dispose();
      },
    );
  });

  it("rechecks recovery after asynchronous blob preparation, immediately before image commit", async () => {
    const studio = new Studio({ project, userId: "u1", serverSave: false });
    await studio.start(fakeCanvas());
    const store = studio.internals.store!;
    const commit = vi.spyOn(store, "transact");
    const blobStarted = deferred<void>();
    const blobFinished = deferred<{ hash: string; ref: object }>();
    imagePreparation.prepare.mockResolvedValueOnce({
      w: 1,
      h: 1,
      name: "test",
      pieces: [{ at: [0, 0], bytes: new Uint8Array([1]) }],
    });
    imagePreparation.blob.mockImplementationOnce(() => {
      blobStarted.resolve();
      return blobFinished.promise;
    });
    const importing = studio.importImage(new Blob(["test"]));
    await blobStarted.promise;
    (studio as unknown as { enterRecovery(message: string): void }).enterRecovery(
      "Recovery required",
    );
    blobFinished.resolve({ hash: "h", ref: {} });
    await importing;
    expect(commit).not.toHaveBeenCalled();
    expect(studio.getState().readOnly).toBe(true);
    await studio.dispose();
  });

  it("still permits a completed image preparation on the active writable document", async () => {
    const studio = new Studio({ project, userId: "u1", serverSave: false });
    await studio.start(fakeCanvas());
    imagePreparation.prepare.mockResolvedValueOnce({ w: 1, h: 1, name: "test", pieces: [] });
    await studio.importImage(new Blob(["test"]));
    expect(studio.internals.store!.transact).toHaveBeenCalledOnce();
    await studio.dispose();
  });

  it("rechecks the layer allowance immediately before committing a deferred image import", async () => {
    const studio = new Studio({ project, userId: "u1", serverSave: false });
    await studio.start(fakeCanvas());
    const prepared = deferred<{ w: number; h: number; name: string; pieces: [] }>();
    imagePreparation.prepare.mockReturnValueOnce(prepared.promise);
    const importing = studio.importImage(new Blob(["test"]));
    studio.setLayerLimit(1); // the existing layer now fills this fixture's allowance
    prepared.resolve({ w: 1, h: 1, name: "test", pieces: [] });
    await importing;
    expect(studio.internals.store!.transact).not.toHaveBeenCalled();
    expect(studio.getState().toolNotice).toContain("allows 1 layers");
    await studio.dispose();
  });

  it.each(["recovery", "restart"] as const)(
    "does not commit an image import that finishes after %s",
    async (transition) => {
      const studio = new Studio({ project, userId: "u1", serverSave: false });
      const canvas = fakeCanvas();
      await studio.start(canvas);
      const originalStore = studio.internals.store!;
      const commit = vi.spyOn(originalStore, "transact");
      const before = originalStore.layers();
      const prepared = deferred<{ w: number; h: number; name: string; pieces: [] }>();
      imagePreparation.prepare.mockReturnValueOnce(prepared.promise);
      const importing = studio.importImage(new Blob(["test"]));
      expect(imagePreparation.prepare).toHaveBeenCalledOnce();
      if (transition === "recovery") {
        (studio as unknown as { enterRecovery(message: string): void }).enterRecovery(
          "Recovery required",
        );
        expect(studio.getState().readOnly).toBe(true);
      } else {
        await studio.dispose();
        await studio.start(canvas);
      }
      prepared.resolve({ w: 1, h: 1, name: "test", pieces: [] });
      await importing;
      expect(commit).not.toHaveBeenCalled();
      expect(originalStore.layers()).toEqual(before);
      if (transition === "restart") {
        expect(studio.internals.store).not.toBe(originalStore);
        expect(studio.internals.store!.transact).not.toHaveBeenCalled();
        expect(studio.getState().importing).toBe(false);
      }
      await studio.dispose();
    },
  );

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
