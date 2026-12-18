import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clipboard, clipToken } from "@/lib/drawing/clipboard";

/**
 * The workspace studio must survive React's development double mount (Strict Mode):
 * start → dispose → start on the same instance has to end "ready", with exactly one live
 * set of engine resources. Before the fix the second start saw the first dispose and stopped,
 * leaving the canvas on "Opening your canvas…".
 *
 * The engine is replaced by small fakes: this tests the studio's lifecycle, not WebGL.
 */

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (v: T) => void;
  reject: (reason: Error) => void;
};
const deferred = <T>(): Deferred<T> => {
  let resolve!: (v: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((r, j) => {
    resolve = r;
    reject = j;
  });
  return { promise, resolve, reject };
};

const live = { persistence: 0, renderer: 0, router: 0, store: 0 };
let loadGate: Deferred<"empty"> | null = null;
let flushGate: Deferred<boolean> | null = null;
const opened: number[] = [];
const penEvents: ((event: "pressure-real" | "pressure-binary") => void)[] = [];
const imagePreparation = vi.hoisted(() => ({ prepare: vi.fn(), blob: vi.fn() }));
const editing = vi.hoisted(() => ({ transform: vi.fn(), fill: vi.fn() }));
vi.mock("@/lib/drawing/image-import", async (original) => ({
  ...(await original<typeof import("@/lib/drawing/image-import")>()),
  prepareImage: imagePreparation.prepare,
}));

vi.mock("@drawtogether/engine", async () => {
  const { selectionItemCount } = await import("../../../packages/engine/src/doc/transform");
  let copyId = 0;
  class FakeStore {
    doc = {};
    meta = { width: 800, height: 600 };
    readOnly = false;
    transact = vi.fn();
    blobRef = vi.fn();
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
    constructor(
      _element: unknown,
      opts: { onPenEvent: (event: "pressure-real" | "pressure-binary") => void },
    ) {
      live.router++;
      penEvents.push(opts.onPenEvent);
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
    selectionItemCount,
    validateBlobRef: () => ({ ok: true }),
    blobHash: async () => "asset",
    sniffBlob: () => ({ mime: "image/png", w: 1, h: 1 }),
    viewToCanvas: (_camera: unknown, p: unknown) => p,
    newId: () => `copy-${++copyId}`,
    opsBounds: () => [0, 0, 10, 10],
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
  clipboard.set(null);
  Object.assign(live, { persistence: 0, renderer: 0, router: 0, store: 0 });
  loadGate = null;
  flushGate = null;
  opened.length = 0;
  penEvents.length = 0;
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
  it("clears the fallback warning when the driver starts reporting real pressure", async () => {
    const studio = new Studio({ project, userId: "u1", serverSave: false });
    await studio.start(fakeCanvas());
    try {
      penEvents.at(-1)!("pressure-binary");
      expect(studio.getState()).toMatchObject({ pressure: "binary", penNotice: true });
      penEvents.at(-1)!("pressure-real");
      expect(studio.getState()).toMatchObject({ pressure: "real", penNotice: false });
    } finally {
      await studio.dispose();
    }
  });

  const clipWith = (op: object) =>
    clipboard.set({
      id: "paste",
      canvasId: "other",
      brushes: {},
      pastes: 0,
      bounds: { x: 0, y: 0, w: 10, h: 10 },
      parts: [
        { layerId: "source", image: false, ops: [op as import("@drawtogether/engine").KnownOp] },
      ],
    });

  it.each([
    { id: "op", k: "shape", v: 1, clip: "absent" },
    { id: "op", k: "raster", v: 1, erase: { mask: "asset", at: [0, 0] } },
  ])("does not transact a paste with missing or unsupported assets: $k", async (op) => {
    const studio = new Studio({ project, userId: "u1", serverSave: false });
    await studio.start(fakeCanvas());
    try {
      Object.assign(studio.getState(), { tool: "select", activeLayerId: "L1" });
      clipWith(op);
      expect(await studio.pasteClip()).toBe(false);
      expect(studio.internals.store!.transact).not.toHaveBeenCalled();
      expect(editing.transform).not.toHaveBeenCalled();
      expect(studio.getState().toolNotice).toContain("missing, invalid, or unsupported");
    } finally {
      await studio.dispose();
    }
  });

  it("refuses the paste transaction if a validated dependency changes during preparation", async () => {
    const studio = new Studio({ project, userId: "u1", serverSave: false });
    await studio.start(fakeCanvas());
    try {
      Object.assign(studio.getState(), { tool: "select", activeLayerId: "L1" });
      const store = studio.internals.store!;
      const blobRef = vi.spyOn(store, "blobRef");
      blobRef.mockReturnValue({
        inline: new Uint8Array([1]),
        mime: "image/png",
        w: 1,
        h: 1,
      } as never);
      clipWith({ id: "op", k: "text", v: 1, raster: "asset" });
      const started = deferred<void>(),
        finished = deferred<object[]>();
      editing.transform.mockImplementationOnce(() => {
        started.resolve();
        return finished.promise;
      });
      const pasting = studio.pasteClip();
      await started.promise;
      blobRef.mockReturnValue(undefined);
      finished.resolve([{ oldId: "op", op: { id: "copy", k: "text", raster: "asset" } }]);
      expect(await pasting).toBe(false);
      expect(store.transact).not.toHaveBeenCalled();
      expect(studio.getState().toolNotice).toContain("data changed");
    } finally {
      await studio.dispose();
    }
  });

  const selectForCopy = (studio: InstanceType<typeof Studio>) =>
    Object.assign(studio, {
      session: {
        parts: [{ layerId: "L1", ids: new Set(["op"]), image: false }],
        base: { x: 0, y: 0, w: 10, h: 10 },
        m: [1, 0, 0, 1, 3, 4],
        history: [],
      },
    });

  it("rejects raster erase copies before transformation, keeping Cut's originals intact", async () => {
    const studio = new Studio({ project, userId: "u1", serverSave: false });
    await studio.start(fakeCanvas());
    try {
      selectForCopy(studio);
      vi.spyOn(studio.internals.store!, "ops").mockReturnValue([
        {
          id: "op",
          v: 1,
          k: "raster",
          erase: { mask: "asset", at: [0, 0] },
          place: { patch: "asset", at: [0, 0] },
        } as never,
      ]);
      expect(await studio.cutSelection()).toBe(false);
      expect(editing.transform).not.toHaveBeenCalled();
      expect(studio.internals.store!.transact).not.toHaveBeenCalled();
      expect(clipboard.get()).toBeNull();
      expect(studio.getState().toolNotice).toContain("Nothing was copied or cut");
    } finally {
      await studio.dispose();
    }
  });

  it.each(["same studio", "another studio"])(
    "the newest copy wins reverse completion in %s",
    async (where) => {
      const firstStudio = new Studio({ project, userId: "u1", serverSave: false });
      const secondStudio =
        where === "same studio"
          ? firstStudio
          : new Studio({ project, userId: "u1", serverSave: false });
      const writeText = vi.fn(async () => {});
      vi.stubGlobal("navigator", { clipboard: { writeText } });
      await firstStudio.start(fakeCanvas());
      if (secondStudio !== firstStudio) await secondStudio.start(fakeCanvas());
      selectForCopy(firstStudio);
      selectForCopy(secondStudio);
      const older = deferred<object[]>(),
        newer = deferred<object[]>();
      editing.transform
        .mockImplementationOnce(() => older.promise)
        .mockImplementationOnce(() => newer.promise);
      const a = firstStudio.copySelection(),
        b = secondStudio.copySelection();
      expect(editing.transform).toHaveBeenCalledTimes(2);
      expect(writeText).not.toHaveBeenCalled(); // no premature system marker
      newer.resolve([{ oldId: "op", op: { v: 1, k: "shape", id: "newer" } }]);
      expect(await b).toBe(true);
      const published = clipboard.get();
      await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith(clipToken(published!)));
      older.resolve([{ oldId: "op", op: { v: 1, k: "shape", id: "older" } }]);
      expect(await a).toBe(false);
      expect(clipboard.get()).toBe(published);
      expect(published!.parts[0].ops[0].id).toBe("newer");
      expect(writeText).toHaveBeenCalledTimes(1);
      await firstStudio.dispose();
      if (secondStudio !== firstStudio) await secondStudio.dispose();
    },
  );

  it.each(["dispose", "restart"])(
    "does not publish or mark the system clipboard after %s",
    async (transition) => {
      const studio = new Studio({ project, userId: "u1", serverSave: false });
      const writeText = vi.fn(async () => {});
      vi.stubGlobal("navigator", { clipboard: { writeText } });
      const canvas = fakeCanvas();
      await studio.start(canvas);
      selectForCopy(studio);
      const prepared = deferred<object[]>();
      editing.transform.mockImplementationOnce(() => prepared.promise);
      const copying = studio.copySelection();
      expect(editing.transform).toHaveBeenCalledOnce();
      await studio.dispose();
      if (transition === "restart") await studio.start(canvas);
      prepared.resolve([{ oldId: "op", op: { v: 1, k: "shape", id: "stale" } }]);
      expect(await copying).toBe(false);
      expect(clipboard.get()).toBeNull();
      expect(writeText).not.toHaveBeenCalled();
      if (transition === "restart") await studio.dispose();
    },
  );

  it("Studio A falls back to the newest shared clip after Studio B's OS write fails", async () => {
    const a = new Studio({ project, userId: "u1", serverSave: false });
    const b = new Studio({ project, userId: "u1", serverSave: false });
    const writeText = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("denied"));
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    await a.start(fakeCanvas());
    await b.start(fakeCanvas());
    try {
      editing.transform.mockResolvedValue([{ oldId: "op", op: { v: 1, k: "shape", id: "copy" } }]);
      selectForCopy(a);
      selectForCopy(b);
      expect(await a.copySelection()).toBe(true);
      const old = clipboard.get()!;
      await vi.waitFor(() => expect(clipboard.onSystem(old)).toBe(true));
      expect(await b.copySelection()).toBe(true);
      const newest = clipboard.get()!;
      expect(newest.id).not.toBe(old.id);
      await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
      expect(clipboard.onSystem(newest)).toBe(false);
      let pasted: typeof newest | null = null;
      vi.spyOn(a, "pasteClip").mockImplementation(async () => {
        pasted = clipboard.get();
        return true;
      });
      expect(a.pasteFromSystem(clipToken(old), false)).toBe(true);
      expect(pasted).toBe(newest);
      // A failure on B must not leave A's previous success attached to the new clip.
      expect(clipboard.onSystem(old)).toBe(false);
    } finally {
      await a.dispose();
      await b.dispose();
    }
  });

  it("ignores an older preparation rejection after a newer copy has succeeded", async () => {
    const studio = new Studio({ project, userId: "u1", serverSave: false });
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    await studio.start(fakeCanvas());
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      selectForCopy(studio);
      const older = deferred<object[]>(),
        newer = deferred<object[]>();
      editing.transform.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
      const first = studio.copySelection(),
        second = studio.copySelection();
      newer.resolve([{ oldId: "op", op: { v: 1, k: "shape", id: "newer" } }]);
      expect(await second).toBe(true);
      const published = clipboard.get()!;
      await vi.waitFor(() => expect(clipboard.onSystem(published)).toBe(true));
      const notice = studio.getState().toolNotice;
      older.reject(new Error("older transform failed"));
      expect(await first).toBe(false);
      expect(clipboard.get()).toBe(published);
      expect(clipboard.onSystem(published)).toBe(true);
      expect(studio.getState().toolNotice).toBe(notice);
      expect(error).not.toHaveBeenCalled();
      expect(writeText).toHaveBeenCalledOnce();
    } finally {
      error.mockRestore();
      await studio.dispose();
    }
  });

  it.each(["resolve", "reject"] as const)(
    "an issued OS write that %ss after restart cannot confirm the new clip",
    async (completion) => {
      const studio = new Studio({ project, userId: "u1", serverSave: false });
      const oldStarted = deferred<void>(),
        nextStarted = deferred<void>();
      const oldWrite = deferred<void>(),
        nextWrite = deferred<void>();
      const writeText = vi
        .fn()
        .mockImplementationOnce(() => {
          oldStarted.resolve();
          return oldWrite.promise;
        })
        .mockImplementationOnce(() => {
          nextStarted.resolve();
          return nextWrite.promise;
        });
      vi.stubGlobal("navigator", { clipboard: { writeText } });
      const canvas = fakeCanvas();
      await studio.start(canvas);
      try {
        editing.transform.mockResolvedValue([
          { oldId: "op", op: { v: 1, k: "shape", id: "copy" } },
        ]);
        selectForCopy(studio);
        await studio.copySelection();
        await oldStarted.promise;
        const old = clipboard.get()!;
        await studio.dispose();
        await studio.start(canvas);
        selectForCopy(studio);
        await studio.copySelection();
        const next = clipboard.get()!;
        expect(clipboard.onSystem(next)).toBe(false);
        if (completion === "resolve") oldWrite.resolve();
        else oldWrite.reject(new Error("denied after disposal"));
        await nextStarted.promise; // old completion has settled and the queue has advanced
        expect(clipboard.onSystem(old)).toBe(false);
        expect(clipboard.onSystem(next)).toBe(false);
        expect(clipboard.get()).toBe(next);
        nextWrite.resolve();
        await vi.waitFor(() => expect(clipboard.onSystem(next)).toBe(true));
      } finally {
        oldWrite.resolve();
        nextWrite.resolve();
        await studio.dispose();
      }
    },
  );

  it("does not confirm a clipboard write completing after disposal without a replacement", async () => {
    const studio = new Studio({ project, userId: "u1", serverSave: false });
    const started = deferred<void>(),
      finished = deferred<void>();
    vi.stubGlobal("navigator", {
      clipboard: {
        writeText: () => {
          started.resolve();
          return finished.promise;
        },
      },
    });
    await studio.start(fakeCanvas());
    const queued = vi.spyOn(clipboard, "writeSystem");
    try {
      editing.transform.mockResolvedValue([{ oldId: "op", op: { v: 1, k: "shape", id: "copy" } }]);
      selectForCopy(studio);
      await studio.copySelection();
      await started.promise;
      const clip = clipboard.get()!;
      const completion = queued.mock.results[0].value as Promise<boolean>;
      await studio.dispose();
      finished.resolve();
      // Wait for this exact request, without invalidating it via a newer copy.
      // This isolates disposal's lifecycle guard from the latest-request guard.
      expect(await completion).toBe(false);
      expect(clipboard.get()).toBe(clip);
      expect(clipboard.onSystem(clip)).toBe(false);
    } finally {
      finished.resolve();
      queued.mockRestore();
      await studio.dispose();
    }
  });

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
