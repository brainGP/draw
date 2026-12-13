import type * as Engine from "@drawtogether/engine";
import { activeGlContexts, trackGlContext } from "./gl-budget";
import { renderDpr, renderMaxDpr } from "./pixel-ratio";
import type { ProjectDTO } from "@/lib/projects/schemas";
import type { RoomConnection } from "@/lib/rooms/connection";
import { CanvasSync } from "./canvas-sync";
import { LiveSender, RemoteLiveLayer } from "./live-strokes";
import { comboFromEvent, matchShortcut, shortcutStore, type ShortcutId } from "./shortcuts";

/**
 * Studio: the drawing workspace's controller (client only). It owns the engine objects
 * (document store, local persistence, renderer, brush tool, input router) and exposes a small
 * immutable state snapshot for React (useSyncExternalStore). React never sits in the pointer
 * path: input goes straight from the canvas to the engine.
 *
 * Honest by construction:
 *  - saving is local first (LocalPersistence), then to the server (CanvasSync): room canvases
 *    live, solo canvases debounced; problems (offline, refused) are shown;
 *  - pen pressure is the device's or nothing (the engine never simulates it);
 *  - features the engine doesn't implement have no controls here.
 */

/** Discards the user asked for themselves: not worth a development warning. */
const USER_CANCELS = new Set(["undo", "redo", "escape", "pinch"]);

export type ToolId = "brush" | "eraser" | "lasso" | "fill" | "eyedropper" | "hand";

/** Bucket fill settings (the colours come from the colour pair). */
export type FillSettings = {
  style: Engine.FillStyle;
  /** 0–255. */
  tolerance: number;
  /** px */
  expand: number;
  /** px */
  soften: number;
  /** Close openings in lines up to about 2 × this many px (0: off). */
  gap: number;
};
export const DEFAULT_FILL_SETTINGS: FillSettings = {
  style: "solid",
  tolerance: 40,
  expand: 1,
  soften: 0,
  gap: 16,
};
export type StudioStatus = "loading" | "ready" | "unsupported" | "error";

export type StudioState = {
  status: StudioStatus;
  error: string | null;
  save: Engine.LocalSaveStatus;
  /** "restored": artwork found on this device; "empty": first open here. */
  loadResult: Engine.LoadResult | null;
  tool: ToolId;
  brushId: Engine.BrushPresetId;
  eraserId: Engine.BrushPresetId;
  /** Size (px) and opacity (0–1) of the current brush or eraser preset. */
  size: number;
  opacity: number;
  color: number;
  /** The second colour; X swaps it with the primary. */
  secondaryColor: number;
  recentColors: number[];
  /** Top layer first (UI order). */
  layers: Engine.LayerView[];
  activeLayerId: string | null;
  canUndo: boolean;
  canRedo: boolean;
  /** Camera scale (canvas px → CSS px). */
  zoom: number;
  pressure: "unknown" | "real" | "binary" | "none";
  penNotice: boolean;
  readOnly: boolean;
  /** Why drawing is blocked right now (locked/hidden layer, read-only), or null. */
  blocked: string | null;
  spacePan: boolean;
  /** Room canvases: "live" while in step with the server, "pending" while changes wait. */
  sync: "off" | "loading" | "live" | "pending";
  /** The server refused a change (e.g. "It's not your turn on this canvas"), or null. */
  syncProblem: string | null;
  fill: FillSettings;
  /** A bucket fill is being worked out. */
  filling: boolean;
  /** A short message about the last tool action (e.g. a fill that couldn't be made), or null. */
  toolNotice: string | null;
};

const MAX_RECENT = 10;
export const MAX_LAYERS = 64;
/** Neutral pasteboard around the artboard (premultiplied #e9e9f1): calm, never saturated. */
const PASTEBOARD: [number, number, number, number] = [0.914, 0.914, 0.945, 1];

type Listener = () => void;
type Opts = {
  project: ProjectDTO;
  userId: string;
  onThumbnail?: (blob: Blob) => Promise<void>;
  /** False for a secondary canvas on the page (side-by-side viewer): no shortcuts. */
  keyboard?: boolean;
  /** False: a solo canvas stays on this device (tests, dev pages). Default true. */
  serverSave?: boolean;
  /** A draw-together room canvas: synced through the server, with live strokes. */
  room?: {
    roomId: string;
    /** Null when the room has expired: the canvas still syncs on open and close. */
    connection: RoomConnection | null;
    /** Name and colour of a participant, for the name tag on their live strokes. */
    person: (userId: string) => { name: string; color: string } | null;
  };
  /**
   * Upper bound on device pixels per CSS px (canvas and overlays). Friends' canvases shown
   * small in a room use 1: they're scaled down on screen, so more pixels would be invisible
   * and cost GPU memory (each preview is its own WebGL canvas).
   */
  maxDpr?: number;
};

export type PerfSample = { stats: Engine.RendererStats; fps: number; gpu: string };

export class Studio {
  private state: StudioState;
  private readonly listeners = new Set<Listener>();
  private engine: typeof Engine | null = null;
  private store: Engine.YDocStore | null = null;
  private persistence: Engine.LocalPersistence | null = null;
  private renderer: Engine.Renderer | null = null;
  private tool: Engine.BrushTool | null = null;
  private router: Engine.InputRouter | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private readonly cleanups: (() => void)[] = [];
  private sync: CanvasSync | null = null;
  private lock: string | null = null;
  private liveOverlay: HTMLCanvasElement | null = null;
  /** Bumped by every start() and dispose(); stale async work from an earlier run stops. */
  private gen = 0;
  private sizes = new Map<Engine.BrushPresetId, number>();
  private opacities = new Map<Engine.BrushPresetId, number>();
  private brushSeq = 0;
  private fitted = false;
  private penSeen = false;
  private touches = new Map<number, { x: number; y: number }>();
  private gesture: {
    kind: "pan" | "pinch";
    startCam: Engine.Camera;
    startDist: number;
    startMid: { x: number; y: number };
    startPt: { x: number; y: number };
  } | null = null;
  private panPointer: number | null = null;
  private thumbTimer: ReturnType<typeof setTimeout> | null = null;
  private thumbDirty = false;
  private perfEnabled = false;
  private perfSample: PerfSample | null = null;
  private readonly perfListeners = new Set<Listener>();
  private perfWindow = { t: 0, frames: 0, fps: 0 };

  constructor(private readonly opts: Opts) {
    const viewer = opts.project.role === "viewer";
    this.state = {
      status: "loading",
      error: null,
      save: "loading",
      loadResult: null,
      tool: viewer ? "hand" : "brush",
      brushId: "ink",
      eraserId: "eraser",
      size: 8,
      opacity: 1,
      color: 0x101014,
      secondaryColor: 0xffffff,
      recentColors: [],
      layers: [],
      activeLayerId: null,
      canUndo: false,
      canRedo: false,
      zoom: 1,
      pressure: "unknown",
      penNotice: false,
      readOnly: viewer,
      blocked: viewer ? "View only" : null,
      spacePan: false,
      sync: opts.room ? "loading" : "off",
      syncProblem: null,
      fill: loadFillSettings(),
      filling: false,
      toolNotice: null,
    };
  }

  /* ------------------------------------------------------------ React glue */

  subscribe = (l: Listener) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };
  getState = () => this.state;
  private set(patch: Partial<StudioState>) {
    this.state = { ...this.state, ...patch };
    for (const l of this.listeners) l();
  }

  /* -------------------------------------------------------------- startup */

  async start(canvas: HTMLCanvasElement) {
    // React may mount, clean up and mount again (Strict Mode in development): each start is a
    // fresh run, and anything still pending from an earlier run checks `live()` and stops.
    const gen = ++this.gen;
    const live = () => gen === this.gen;
    this.state = { ...this.state, status: "loading", error: null };
    this.canvas = canvas;
    const { project, userId } = this.opts;
    try {
      const engine = await import("@drawtogether/engine");
      if (!live()) return;
      this.engine = engine;
      for (const p of engine.BRUSH_PRESETS) {
        this.sizes.set(p.id, p.params.size);
        this.opacities.set(p.id, p.params.opacity);
      }

      // A restart (hot reload, remount) must not read this canvas from IndexedDB before the
      // previous run has written its last strokes, or they'd be missing until a reload.
      await this.disposing;
      if (!live()) return;
      const store = engine.createDocStore();
      this.store = store;
      const persistence = new engine.LocalPersistence(store.doc, project.id);
      this.persistence = persistence;
      this.cleanups.push(persistence.onStatus((s) => this.set({ save: s })));
      const loadResult = await persistence.loaded;
      if (!live()) return;

      // Room canvas: bring the local copy up to date before anything else (the server made
      // its first state; initialize() below then changes nothing).
      let serverSV: Uint8Array | null = null;
      const room = this.opts.room;
      // Every canvas has a server copy: rooms share theirs live, solo canvases save theirs
      // (debounced). The device copy (IndexedDB) keeps working offline either way.
      const sync =
        this.opts.serverSave !== false || room
          ? new CanvasSync({
              store,
              projectId: project.id,
              mode: room ? "room" : "solo",
              connection: room?.connection ?? null,
              canWrite: () => this.opts.project.role !== "viewer" && this.lock === null,
              onProblem: (p) =>
                this.set({
                  sync: p?.kind === "pending" ? "pending" : "live",
                  ...(p?.kind === "rejected" ? { syncProblem: p.message } : {}),
                }),
            })
          : null;
      this.sync = sync;
      // Rooms, and canvases not on this device yet, wait for the server copy; a solo canvas
      // already here opens at once and syncs in the background.
      if (sync && (room || !store.initialized)) {
        try {
          serverSV = await Promise.race([
            sync.pull(),
            new Promise<never>((_, rej) => setTimeout(() => rej(new Error("timeout")), 15_000)),
          ]);
        } catch {
          if (!live()) return;
          // Nothing on this device, and the server may have the drawing: starting a blank
          // copy now would add a second "Layer 1" once both meet. A canvas never drawn on
          // (solo, no drawingStartedAt) is safe to start offline.
          if (!store.initialized && (room || project.drawingStartedAt)) {
            this.set({
              status: "error",
              error: room
                ? "Couldn't load this room canvas. Check your connection, then reload."
                : "Couldn't load this canvas. Check your connection, then reload.",
            });
            return;
          }
          // A copy is on this device: draw now, catch up when the connection is back.
        }
        if (!live()) return;
      }
      store.initialize(
        {
          width: project.canvasWidth,
          height: project.canvasHeight,
          background: {
            color: parseInt(project.backgroundColor.slice(1), 16),
            transparent: project.backgroundTransparent,
          },
          createdAt: Date.now(),
        },
        { name: "Layer 1", createdBy: userId },
      );

      let renderer: Engine.Renderer;
      try {
        const blobs = new engine.IndexedDbBlobStore();
        this.cleanups.push(() => blobs.close());
        renderer = new engine.Renderer(canvas, {
          store,
          blobs,
          tileBudget:
            this.debugTileBudget ??
            engine.tierTileBudget(navigator.maxTouchPoints > 0 ? "T3" : "T2"),
          pasteboard: PASTEBOARD,
          onFrame: this.perfEnabled ? (s) => this.onPerfFrame(s, gpuName(canvas)) : undefined,
        });
      } catch (err) {
        this.set({
          status: "unsupported",
          save: persistence.status,
          loadResult,
          error: err instanceof Error ? err.message : String(err),
        });
        return;
      }
      this.renderer = renderer;
      if (this.authors) {
        const keep = new Set(this.authors);
        renderer.setAuthorFilter((by) => keep.has(by));
      }
      const untrack = trackGlContext();
      this.cleanups.push(() => {
        renderer.destroy();
        untrack();
      });
      this.cleanups.push(
        engine.observeViewport(
          canvas,
          (s) => {
            renderer.resize(s);
            if (!this.fitted && s.cssW > 0 && s.cssH > 0) {
              this.fitted = true;
              this.fit();
            } else if (this.fittedView) this.fit();
            this.emitView();
          },
          window,
          Math.min(renderMaxDpr(), this.opts.maxDpr ?? Infinity),
        ),
      );

      const tool = new engine.BrushTool({ store, renderer, author: userId });
      this.tool = tool;
      tool.color = this.state.color;
      tool.color2 = this.state.secondaryColor;
      // Live strokes: yours go to the room as you draw; theirs appear on the live overlay.
      const liveOut = room?.connection
        ? new LiveSender({
            roomId: room.roomId,
            projectId: project.id,
            enabled: () => !this.state.readOnly,
            style: () => ({
              color: this.state.color,
              size: this.state.size,
              opacity: this.state.opacity,
              erase: this.state.tool === "eraser",
            }),
          })
        : null;
      if (room?.connection && liveOut) {
        const remote = new RemoteLiveLayer({
          canvas: () => this.liveOverlay,
          camera: () => this.renderer?.camera ?? null,
          canvasToView: engine.canvasToView,
          person: room.person,
          maxDpr: this.opts.maxDpr,
        });
        this.cleanups.push(
          room.connection.onLive(project.id, (s) => remote.add(s)),
          room.connection.onUpdate(project.id, (_u, by) => remote.settle(by ?? undefined)),
          () => remote.dispose(),
          () => liveOut.dispose(),
        );
      }
      const router = new engine.InputRouter(canvas, {
        renderer,
        tool,
        accept: (e) => this.acceptDraw(e),
        onRawSample: liveOut ? (s) => liveOut.sample(s) : undefined,
        onPenEvent: (e) => {
          if (e === "pressure-binary") this.set({ penNotice: true, pressure: "binary" });
          if (e === "pressure-real") this.set({ pressure: "real" });
        },
        onStroke: (r) => {
          if (r.committed) {
            this.noteCommit();
            if (r.recovered) {
              this.strokeCounts.recovered[r.recovered] =
                (this.strokeCounts.recovered[r.recovered] ?? 0) + 1;
              // Kept, not lost: noted so input problems on a device stay visible in development.
              if (process.env.NODE_ENV !== "production")
                console.info(`DrawTogether: stroke kept after ${r.recovered}`, r);
            }
            this.rememberColor();
          } else {
            liveOut?.end();
            this.strokeCounts.cancelled++;
            const why = r.reason ?? "unknown";
            this.strokeCounts.reasons[why] = (this.strokeCounts.reasons[why] ?? 0) + 1;
            // Expected discards (the user's own Escape, undo, tool switch, pinch) stay quiet.
            if (process.env.NODE_ENV !== "production" && !USER_CANCELS.has(why))
              console.warn(`DrawTogether: a stroke was discarded (${why})`, r);
          }
        },
        onError: (err) => console.error("drawing error", err),
      });
      this.router = router;
      this.cleanups.push(() => router.destroy());

      const refresh = () => this.refreshDoc();
      this.cleanups.push(
        store.on("layersChanged", refresh),
        store.on("opsChanged", () => {
          refresh();
          this.thumbDirty = true;
        }),
        store.on("metaChanged", refresh),
        // Undo/Redo buttons: the stacks change after the change events above.
        store.on("historyChanged", refresh),
      );
      this.cleanups.push(
        persistence.onSaved(() => {
          if (this.thumbDirty) this.scheduleThumbnail(4_000);
        }),
      );
      if (sync) {
        sync.start(serverSV ?? new Uint8Array());
        this.set({ sync: "live" });
      }
      this.bindGestures(canvas);
      if (this.opts.keyboard !== false) this.bindKeys();
      const top = store.layers().at(-1)?.id ?? null;
      this.setActiveLayer(top);
      await this.applyBrush();
      if (!live()) return;
      this.set({ status: "ready", loadResult, save: persistence.status });
      refresh();
      // First open of a canvas without a thumbnail: upload one (background, or artwork
      // restored on this device) so its card on the canvases page shows it.
      if (!project.thumbnailUrl) {
        this.thumbDirty = true;
        this.scheduleThumbnail(800);
      }
    } catch (err) {
      console.error(err);
      this.set({ status: "error", error: err instanceof Error ? err.message : String(err) });
    }
  }

  /** Flushes local saves and releases everything. */
  /** The last dispose's final save; the next start waits for it. */
  private disposing: Promise<void> = Promise.resolve();

  dispose(): Promise<void> {
    this.stopFollow();
    const done = this.disposeRun();
    this.disposing = done.catch(() => {});
    return done;
  }

  private async disposeRun() {
    this.gen++;
    // Take everything this run owns synchronously, so a restart that begins while the
    // awaits below are pending can't have its new resources released here.
    const cleanups = this.cleanups.splice(0).reverse();
    const persistence = this.persistence;
    const store = this.store;
    const sync = this.sync;
    this.persistence = null;
    this.store = null;
    this.sync = null;
    if (this.thumbTimer) clearTimeout(this.thumbTimer);
    this.thumbTimer = null;
    // snapshot() runs synchronously at the start of uploadThumbnail, before the renderer goes.
    const thumb = this.thumbDirty ? this.uploadThumbnail().catch(() => {}) : null;
    for (const c of cleanups) {
      try {
        c();
      } catch {
        /* keep releasing the rest */
      }
    }
    this.renderer = null;
    this.tool = null;
    this.router = null;
    this.touches.clear();
    this.gesture = null;
    this.panPointer = null;
    this.fitted = false;
    await thumb;
    // Room canvases: send what's still waiting before the copy goes away.
    await sync?.dispose().catch(() => {});
    await persistence?.flush().catch(() => false);
    await persistence?.destroy().catch(() => {});
    store?.destroy();
  }

  /**
   * Stops (reason) or allows (null) drawing for a while, e.g. a relay canvas when it isn't
   * your turn. A stroke in progress is finished, not dropped.
   */
  setLock(reason: string | null) {
    if (this.lock === reason) return;
    this.lock = reason;
    if (reason) {
      this.router?.finish();
      this.cancelLasso();
    }
    const viewer = this.opts.project.role === "viewer";
    const readOnly = viewer || this.store?.readOnly === true || reason !== null;
    this.set({
      readOnly,
      blocked: this.blockReason(this.state.activeLayerId),
      canUndo: !readOnly && !!this.store?.canUndo(),
      canRedo: !readOnly && !!this.store?.canRedo(),
      ...(readOnly && this.state.tool !== "hand" ? { tool: "hand" as ToolId } : {}),
      ...(!readOnly && this.state.tool === "hand" && !viewer ? { tool: "brush" as ToolId } : {}),
    });
    void this.applyBrush();
  }

  /** The 2D canvas where other people's strokes in progress are drawn (rooms). */
  setLiveOverlay(canvas: HTMLCanvasElement | null) {
    this.liveOverlay = canvas;
  }

  /** Sends room changes now (before a relay swap). */
  async flushSync() {
    await this.sync?.flush();
  }

  /** Persistence, store, renderer and tool, for the drawing-started notifier and tests. */
  get internals() {
    return {
      engine: this.engine,
      store: this.store,
      persistence: this.persistence,
      renderer: this.renderer,
    };
  }

  /* ------------------------------------------------------------ document */

  private refreshDoc() {
    const store = this.store;
    if (!store) return;
    const layers = store.layers().slice().reverse();
    let active = this.state.activeLayerId;
    if (!active || !layers.some((l) => l.id === active)) {
      active = layers[0]?.id ?? null;
      this.setActiveLayer(active, false);
    }
    this.set({
      layers,
      activeLayerId: active,
      canUndo: !this.state.readOnly && store.canUndo(),
      canRedo: !this.state.readOnly && store.canRedo(),
      readOnly: this.opts.project.role === "viewer" || store.readOnly || this.lock !== null,
      blocked: this.blockReason(active),
    });
  }

  private blockReason(layerId: string | null): string | null {
    if (this.opts.project.role === "viewer") return "View only";
    if (this.lock) return this.lock;
    if (this.store?.readOnly)
      return "This canvas was saved by a newer version of DrawTogether and opens read-only";
    if (!layerId) return "Add a layer to draw";
    const l = this.store?.layer(layerId);
    if (l?.locked) return "This layer is locked";
    if (l && !l.visible) return "This layer is hidden";
    return null;
  }

  setActiveLayer(id: string | null, notify = true) {
    if (this.tool) this.tool.layerId = id;
    this.renderer?.setActiveLayer(id);
    if (notify) this.set({ activeLayerId: id, blocked: this.blockReason(id) });
  }

  private tx(fn: (tx: Engine.DocTx) => void) {
    if (!this.store || this.state.readOnly) return;
    try {
      this.store.transact("local", fn);
    } catch (err) {
      console.error("edit failed", err);
    }
  }

  addLayer() {
    const store = this.store;
    if (!store || this.state.layers.length >= MAX_LAYERS) return;
    const bottomUp = store.layers();
    const at = bottomUp.findIndex((l) => l.id === this.state.activeLayerId);
    let id: string | null = null;
    const n = bottomUp.length + 1;
    this.tx((tx) => {
      id = tx.addLayer(
        { name: `Layer ${n}`, createdBy: this.opts.userId },
        at < 0 ? bottomUp.length : at + 1,
      );
    });
    if (id) this.setActiveLayer(id);
    this.refreshDoc();
  }

  /** Copies a layer (its op records, under new ids) just above it. One undo step. */
  duplicateLayer(id: string) {
    const store = this.store;
    const engine = this.engine;
    if (!store || !engine || this.state.layers.length >= MAX_LAYERS) return;
    const src = store.layer(id);
    if (!src) return;
    const bottomUp = store.layers();
    const at = bottomUp.findIndex((l) => l.id === id);
    let copy: string | null = null;
    this.tx((tx) => {
      copy = tx.addLayer(
        {
          name: `${src.name} copy`.slice(0, 64),
          createdBy: this.opts.userId,
        },
        at + 1,
      );
      tx.updateLayer(copy, { visible: src.visible, opacity: src.opacity, blend: src.blend });
      const ids = new Map<string, string>();
      for (const op of store.ops(id) as Engine.KnownOp[]) {
        const nid = engine.newId();
        ids.set(op.id, nid);
        const cont = "cont" in op && op.cont ? ids.get(op.cont) : undefined;
        tx.addOp(copy, { ...op, id: nid, ...(cont ? { cont } : {}) } as Engine.KnownOp);
      }
    });
    if (copy) this.setActiveLayer(copy);
    this.refreshDoc();
  }

  deleteLayer(id: string) {
    if (this.state.layers.length <= 1) return;
    this.tx((tx) => tx.deleteLayer(id));
    this.refreshDoc();
  }

  /** Moves a layer up (toward the top) or down in the stack. */
  moveLayer(id: string, dir: 1 | -1) {
    const bottomUp = this.store?.layers() ?? [];
    const i = bottomUp.findIndex((l) => l.id === id);
    const to = i + dir;
    if (i < 0 || to < 0 || to >= bottomUp.length) return;
    this.tx((tx) => tx.moveLayer(id, to));
    this.refreshDoc();
  }

  updateLayer(id: string, patch: Engine.LayerPatch) {
    this.tx((tx) => tx.updateLayer(id, patch));
    this.refreshDoc();
  }

  undo() {
    if (this.state.readOnly) return;
    this.router?.cancel("undo");
    this.cancelLasso();
    this.store?.undo();
    this.refreshDoc();
  }

  redo() {
    if (this.state.readOnly) return;
    this.router?.cancel("redo");
    this.cancelLasso();
    this.store?.redo();
    this.refreshDoc();
  }

  /* --------------------------------------------------------------- tools */

  setTool(tool: ToolId) {
    if (this.state.readOnly && tool !== "hand") return;
    // Choosing the tool already in use changes nothing (B while drawing with the brush).
    if (tool === this.state.tool) return;
    // A stroke in progress is kept as drawn, then the new tool takes over.
    this.router?.finish();
    if (this.lasso) this.endLasso(true);
    this.cancelFill();
    const preset = tool === "eraser" ? this.state.eraserId : this.state.brushId;
    this.set({
      tool,
      size: this.sizes.get(preset) ?? this.state.size,
      opacity: this.opacities.get(preset) ?? this.state.opacity,
    });
    void this.applyBrush();
  }

  setPreset(id: Engine.BrushPresetId) {
    const p = this.engine?.BRUSH_PRESETS.find((b) => b.id === id);
    if (!p) return;
    const tool: ToolId = p.kind === "erase" ? "eraser" : "brush";
    this.set({
      tool,
      ...(p.kind === "erase" ? { eraserId: id } : { brushId: id }),
      size: this.sizes.get(id) ?? p.params.size,
      opacity: this.opacities.get(id) ?? p.params.opacity,
    });
    void this.applyBrush();
  }

  setSize(px: number) {
    const size = Math.min(500, Math.max(1, Math.round(px * 2) / 2));
    this.sizes.set(this.currentPreset(), size);
    this.set({ size });
    void this.applyBrush();
  }

  setOpacity(v: number) {
    const opacity = Math.min(1, Math.max(0.01, Math.round(v * 100) / 100));
    this.opacities.set(this.currentPreset(), opacity);
    this.set({ opacity });
    void this.applyBrush();
  }

  setSecondaryColor(color: number) {
    if (this.tool) this.tool.color2 = color;
    this.set({ secondaryColor: color });
  }

  /** Swaps primary and secondary (X). */
  swapColors() {
    const { color, secondaryColor } = this.state;
    if (this.tool) {
      this.tool.color = secondaryColor;
      this.tool.color2 = color;
    }
    this.set({ color: secondaryColor, secondaryColor: color });
  }

  setColor(color: number) {
    if (this.tool) this.tool.color = color;
    this.set({ color });
  }

  private currentPreset(): Engine.BrushPresetId {
    return this.state.tool === "eraser" ? this.state.eraserId : this.state.brushId;
  }

  private rememberColor() {
    const c = this.state.color;
    if (this.state.tool === "eraser") return;
    const recent = [c, ...this.state.recentColors.filter((x) => x !== c)].slice(0, MAX_RECENT);
    this.set({ recentColors: recent });
  }

  /** Prepares the current preset with the chosen size/opacity and hands it to the tool. */
  private async applyBrush() {
    const engine = this.engine;
    if (!engine || !this.tool) return;
    const presetId = this.currentPreset();
    const preset = engine.brushPreset(presetId);
    const seq = ++this.brushSeq;
    const prepared = await engine.prepareBrush({
      ...preset.params,
      size: this.sizes.get(presetId) ?? preset.params.size,
      opacity: this.opacities.get(presetId) ?? preset.params.opacity,
    });
    if (seq !== this.brushSeq || !this.tool) return;
    this.tool.brush = prepared;
  }

  /* -------------------------------------------------------------- camera */

  /** Screen space covered by floating UI (CSS px); "fit" keeps the artboard clear of it. */
  private insets = { top: 0, right: 0, bottom: 0, left: 0 };
  setInsets(i: { top: number; right: number; bottom: number; left: number }) {
    const changed = Object.entries(i).some(([k, v]) => this.insets[k as keyof typeof i] !== v);
    this.insets = i;
    // Re-fit while the user hasn't moved the view since the last fit.
    if (changed && this.fittedView) this.fit();
  }
  private fittedView = false;

  fit() {
    const r = this.renderer;
    const m = this.store?.meta;
    if (!r || !m || !this.engine) return;
    const v = r.viewport;
    const { top, right, bottom, left } = this.insets;
    const w = v.cssW - left - right;
    const h = v.cssH - top - bottom;
    const box =
      w > 120 && h > 120 ? { w, h, x: left, y: top } : { w: v.cssW, h: v.cssH, x: 0, y: 0 };
    // 24 px around the canvas, less in small views (a 56 px thumbnail would keep 8 px of
    // drawing): views under 240 px keep 5% of their short side. The editor never is.
    const short = Math.min(box.w, box.h);
    const pad = short < 240 ? Math.max(2, Math.round(short * 0.05)) : 24;
    const cam = this.engine.fitCamera({ w: box.w, h: box.h }, { w: m.width, h: m.height }, pad);
    this.setCamera(this.engine.panBy(cam, box.x, box.y), true);
    this.fittedView = true;
  }

  /* ------------------------------------------------ follow (watching someone) */

  private followTarget: { x: number; y: number } | null = null;
  private followRaf = 0;

  /**
   * Watching someone draw: glides the view so canvas point (x, y), where their pen is, stays
   * in the middle, zoomed in to about 2.2 × the fitted size (or closer, if already closer).
   */
  followPoint(x: number, y: number) {
    this.followTarget = { x, y };
    if (!this.followRaf && typeof requestAnimationFrame !== "undefined")
      this.followRaf = requestAnimationFrame(this.followStep);
  }

  /** Stops following; `refit` goes back to the whole canvas. */
  stopFollow(refit = false) {
    this.followTarget = null;
    if (this.followRaf) cancelAnimationFrame(this.followRaf);
    this.followRaf = 0;
    if (refit) this.fit();
  }

  private followStep = () => {
    this.followRaf = 0;
    const r = this.renderer;
    const t = this.followTarget;
    const m = this.store?.meta;
    if (!r || !t || !m || !this.engine) return;
    const v = r.viewport;
    const fitted = this.engine.fitCamera({ w: v.cssW, h: v.cssH }, { w: m.width, h: m.height }, 8);
    const want = this.engine.clampScale(Math.max(r.camera.scale, fitted.scale * 2.2));
    let cam = r.camera;
    const mid = { x: v.cssW / 2, y: v.cssH / 2 };
    if (cam.scale < want - 1e-4)
      cam = this.engine.zoomAt(cam, mid, cam.scale + (want - cam.scale) * 0.25);
    const p = this.engine.canvasToView(cam, t);
    const dx = mid.x - p.x;
    const dy = mid.y - p.y;
    cam = this.engine.panBy(cam, dx * 0.18, dy * 0.18);
    this.setCamera(cam);
    if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5 || cam.scale < want - 1e-4)
      this.followRaf = requestAnimationFrame(this.followStep);
  };

  zoomBy(dir: 1 | -1, at?: { x: number; y: number }) {
    const r = this.renderer;
    if (!r || !this.engine) return;
    const v = r.viewport;
    const p = at ?? { x: v.cssW / 2, y: v.cssH / 2 };
    this.setCamera(this.engine.zoomAt(r.camera, p, this.engine.stepZoom(r.camera.scale, dir)));
  }

  /** Zooms to `scale` CSS px per canvas px around the view's middle (zoom menu). */
  zoomTo(scale: number) {
    const r = this.renderer;
    if (!r || !this.engine) return;
    const v = r.viewport;
    this.setCamera(this.engine.zoomAt(r.camera, { x: v.cssW / 2, y: v.cssH / 2 }, scale));
  }

  /** 100%: one canvas pixel per device pixel, centered on the view's middle. */
  actualSize() {
    const r = this.renderer;
    if (!r || !this.engine) return;
    const v = r.viewport;
    this.setCamera(this.engine.zoomAt(r.camera, { x: v.cssW / 2, y: v.cssH / 2 }, 1 / v.dpr));
  }

  private setCamera(c: Engine.Camera, fromFit = false) {
    if (!fromFit) this.fittedView = false;
    this.renderer?.setCamera(c);
    if (Math.abs(c.scale - this.state.zoom) > 1e-6) this.set({ zoom: c.scale });
    this.emitView();
  }

  /* ------------------------------------------- replay (who drew what, in turn) */

  private authors: readonly string[] | null = null;
  /** Shows only these people's strokes (null: everyone's), e.g. a relay canvas step by step. */
  setAuthors(ids: readonly string[] | null) {
    const same =
      ids === this.authors ||
      (ids &&
        this.authors &&
        ids.length === this.authors.length &&
        ids.every((x, i) => x === this.authors![i]));
    if (same) return;
    this.authors = ids;
    const keep = ids ? new Set(ids) : null;
    this.renderer?.setAuthorFilter(keep ? (by) => keep.has(by) : null);
  }

  /* ------------------------------------- view listeners (things drawn beside the canvas) */

  private viewListeners = new Set<Listener>();
  /** Called whenever the camera or the view's size changes (pan, zoom, fit, resize). */
  subscribeView = (l: Listener) => {
    this.viewListeners.add(l);
    return () => this.viewListeners.delete(l);
  };
  private emitView() {
    for (const l of this.viewListeners) l();
  }

  /**
   * The canvas → view mapping as a CSS matrix (a, b, c, d, e, f), view px relative to the
   * artboard element; null until the renderer is up.
   */
  viewMatrix(): [number, number, number, number, number, number] | null {
    const r = this.renderer;
    if (!r || !this.engine) return null;
    const o = this.engine.canvasToView(r.camera, { x: 0, y: 0 });
    const x = this.engine.canvasToView(r.camera, { x: 1, y: 0 });
    const y = this.engine.canvasToView(r.camera, { x: 0, y: 1 });
    return [x.x - o.x, x.y - o.y, y.x - o.x, y.y - o.y, o.x, o.y];
  }

  /**
   * When your canvas is (nearly) out of sight: where, on the edge of the free view, to point
   * back to it (view px) and the direction (radians, 0 = right). Null while it's in view.
   */
  homeGuide(): { x: number; y: number; angle: number } | null {
    const r = this.renderer;
    const m = this.store?.meta;
    if (!r || !m || !this.engine) return null;
    const v = r.viewport;
    if (v.cssW <= 0 || v.cssH <= 0) return null;
    const { top, right, bottom, left } = this.insets;
    const box = { x0: left, y0: top, x1: v.cssW - right, y1: v.cssH - bottom };
    if (box.x1 - box.x0 < 80 || box.y1 - box.y0 < 80) return null;
    const pts = [
      { x: 0, y: 0 },
      { x: m.width, y: 0 },
      { x: 0, y: m.height },
      { x: m.width, y: m.height },
    ].map((p) => this.engine!.canvasToView(r.camera, p));
    const cx0 = Math.min(...pts.map((p) => p.x));
    const cx1 = Math.max(...pts.map((p) => p.x));
    const cy0 = Math.min(...pts.map((p) => p.y));
    const cy1 = Math.max(...pts.map((p) => p.y));
    const ox = Math.max(0, Math.min(cx1, box.x1) - Math.max(cx0, box.x0));
    const oy = Math.max(0, Math.min(cy1, box.y1) - Math.max(cy0, box.y0));
    // Still in sight if a fair piece of it shows (a sliver at the edge doesn't count).
    const seen = ox * oy;
    const boxArea = (box.x1 - box.x0) * (box.y1 - box.y0);
    const canvasArea = Math.max(1, (cx1 - cx0) * (cy1 - cy0));
    if (seen > 0.06 * boxArea || seen > 0.4 * canvasArea) return null;
    const mx = (box.x0 + box.x1) / 2;
    const my = (box.y0 + box.y1) / 2;
    const dx = (cx0 + cx1) / 2 - mx;
    const dy = (cy0 + cy1) / 2 - my;
    const angle = Math.atan2(dy, dx);
    // Walk from the middle toward the canvas until the edge of the free view (inset a little).
    const hx = (box.x1 - box.x0) / 2 - 90;
    const hy = (box.y1 - box.y0) / 2 - 36;
    const t = Math.min(
      Math.abs(dx) > 1e-6 ? Math.max(0, hx) / Math.abs(dx) : Infinity,
      Math.abs(dy) > 1e-6 ? Math.max(0, hy) / Math.abs(dy) : Infinity,
      1,
    );
    return { x: mx + dx * t, y: my + dy * t, angle };
  }

  /* ------------------------------------------------- gestures and input */

  /** InputRouter asks before each pointerdown starts a stroke. */
  private acceptDraw(e: PointerEvent): boolean {
    if (e.pointerType === "pen") this.penSeen = true;
    if (this.state.readOnly || this.state.blocked) return false;
    if (this.state.tool !== "brush" && this.state.tool !== "eraser") return false;
    if (this.state.spacePan || this.gesture) return false;
    // Palm rejection: once a pen has been used, touch is for gestures only.
    if (e.pointerType === "touch" && (this.penSeen || this.touches.size > 1)) return false;
    return true;
  }

  private local(e: { clientX: number; clientY: number }) {
    const r = this.canvas!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private bindGestures(canvas: HTMLCanvasElement) {
    const down = (e: PointerEvent) => {
      if (e.pointerType === "touch") this.touches.set(e.pointerId, this.local(e));
      // Two fingers: cancel any stroke the first finger started and pinch instead.
      if (e.pointerType === "touch" && this.touches.size === 2) {
        this.router?.cancel("pinch");
        this.beginPinch();
        return;
      }
      const panning =
        this.state.tool === "hand" ||
        this.state.spacePan ||
        e.button === 1 ||
        (e.pointerType === "touch" && this.penSeen);
      if (panning && this.panPointer === null && !this.gesture) {
        this.panPointer = e.pointerId;
        this.gesture = {
          kind: "pan",
          startCam: this.renderer!.camera,
          startDist: 0,
          startMid: { x: 0, y: 0 },
          startPt: this.local(e),
        };
        try {
          canvas.setPointerCapture(e.pointerId);
        } catch {
          /* synthetic */
        }
        e.preventDefault();
        return;
      }
      if (this.state.tool === "lasso" && (e.button === 0 || e.pointerType !== "mouse")) {
        this.beginLasso(e);
        return;
      }
      if (this.state.tool === "fill" && (e.button === 0 || e.pointerType !== "mouse")) {
        this.beginFill(e);
        return;
      }
      if (this.state.tool === "eyedropper" && e.button === 0) {
        const p = this.local(e);
        const c = this.renderer?.pickColor(p.x, p.y);
        if (c !== null && c !== undefined) {
          // Alt/Option-click picks the secondary colour and stays on the eyedropper.
          if (e.altKey) this.setSecondaryColor(c);
          else {
            this.setColor(c);
            this.setTool("brush");
          }
        }
        e.preventDefault();
      }
    };
    const move = (e: PointerEvent) => {
      if (e.pointerType === "touch" && this.touches.has(e.pointerId))
        this.touches.set(e.pointerId, this.local(e));
      if (this.fillDrag && e.pointerId === this.fillDrag.pointerId) {
        this.moveFill(e);
        return;
      }
      if (this.lasso && e.pointerId === this.lasso.pointerId) {
        const list = typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : [];
        for (const ev of list.length ? list : [e]) this.addLassoPoint(ev);
        this.drawLassoOverlay();
        return;
      }
      const g = this.gesture;
      if (!g || !this.engine) return;
      if (g.kind === "pan" && e.pointerId === this.panPointer) {
        const p = this.local(e);
        this.setCamera(this.engine.panBy(g.startCam, p.x - g.startPt.x, p.y - g.startPt.y));
      } else if (g.kind === "pinch" && this.touches.size >= 2) {
        const [a, b] = [...this.touches.values()];
        const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
        const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        const scale = this.engine.clampScale((g.startCam.scale * dist) / g.startDist);
        const zoomed = this.engine.zoomAt(g.startCam, g.startMid, scale);
        this.setCamera(this.engine.panBy(zoomed, mid.x - g.startMid.x, mid.y - g.startMid.y));
      }
    };
    const up = (e: PointerEvent) => {
      this.touches.delete(e.pointerId);
      if (this.lasso && e.pointerId === this.lasso.pointerId) {
        if (e.type === "pointerup") this.addLassoPoint(e);
        this.endLasso(e.type === "pointerup");
      }
      if (this.fillDrag && e.pointerId === this.fillDrag.pointerId) {
        if (e.type === "pointerup") this.moveFill(e);
        this.endFill(e.type === "pointerup");
      }
      if (this.gesture?.kind === "pinch" && this.touches.size < 2) this.gesture = null;
      if (e.pointerId === this.panPointer) {
        this.panPointer = null;
        this.gesture = null;
      }
    };
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = this.renderer;
      if (!r || !this.engine) return;
      const p = this.local(e);
      if (e.ctrlKey || e.metaKey) {
        // Trackpad pinch (ctrlKey) or ⌘/Ctrl + wheel: smooth zoom at the cursor.
        const scale = this.engine.clampScale(r.camera.scale * Math.exp(-e.deltaY * 0.01));
        this.setCamera(this.engine.zoomAt(r.camera, p, scale));
      } else {
        const k = e.deltaMode === 1 ? 16 : 1;
        this.setCamera(this.engine.panBy(r.camera, -e.deltaX * k, -e.deltaY * k));
      }
    };
    canvas.addEventListener("pointerdown", down);
    canvas.addEventListener("pointermove", move);
    canvas.addEventListener("pointerup", up);
    canvas.addEventListener("pointercancel", up);
    canvas.addEventListener("wheel", wheel, { passive: false });
    this.cleanups.push(() => {
      canvas.removeEventListener("pointerdown", down);
      canvas.removeEventListener("pointermove", move);
      canvas.removeEventListener("pointerup", up);
      canvas.removeEventListener("pointercancel", up);
      canvas.removeEventListener("wheel", wheel);
    });
  }

  private beginPinch() {
    this.cancelLasso();
    const [a, b] = [...this.touches.values()];
    this.panPointer = null;
    this.gesture = {
      kind: "pinch",
      startCam: this.renderer!.camera,
      startDist: Math.hypot(a.x - b.x, a.y - b.y) || 1,
      startMid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
      startPt: a,
    };
  }

  /** Runs a shortcut's action; false for ones the page handles (export, shortcut list). */
  private runShortcut(id: ShortcutId): boolean {
    switch (id) {
      case "undo":
        this.undo();
        return true;
      case "redo":
        this.redo();
        return true;
      case "zoomIn":
        this.zoomBy(1);
        return true;
      case "zoomOut":
        this.zoomBy(-1);
        return true;
      case "fit":
        this.fit();
        return true;
      case "actualSize":
        this.actualSize();
        return true;
      case "brush":
      case "eraser":
      case "lasso":
      case "fill":
      case "eyedropper":
      case "hand":
        this.setTool(id);
        return true;
      case "swapColors":
        this.swapColors();
        return true;
      case "sizeDown":
        this.setSize(this.state.size / 1.15);
        return true;
      case "sizeUp":
        this.setSize(this.state.size * 1.15);
        return true;
      case "newLayer":
        if (this.state.readOnly) return false;
        this.addLayer();
        return true;
      default:
        return false;
    }
  }

  private bindKeys() {
    // Shortcuts stay live on sliders, buttons and checkboxes; only text entry blocks them.
    const TEXT = new Set(["text", "search", "email", "number", "url", "password", "tel"]);
    const typing = (t: EventTarget | null) =>
      t instanceof HTMLElement &&
      (t.isContentEditable ||
        t.tagName === "TEXTAREA" ||
        t.tagName === "SELECT" ||
        (t instanceof HTMLInputElement && TEXT.has(t.type)));
    const keydown = (e: KeyboardEvent) => {
      if (typing(e.target)) return;
      // Dialogs (shortcut editor, export…) keep their keys to themselves. Menus don't block:
      // a menu that's closing still holds focus for a moment after its item is chosen.
      if (e.target instanceof Element && e.target.closest('[role="dialog"]')) return;
      const k = e.key.toLowerCase();
      // Fixed keys: hold Space to pan, Escape cancels.
      if (k === " " && !e.metaKey && !e.ctrlKey && !e.altKey) {
        if (!e.repeat) this.set({ spacePan: true });
        e.preventDefault();
        return;
      }
      if (k === "escape") {
        this.router?.cancel("escape");
        this.cancelLasso();
        this.cancelFill();
        return;
      }
      // Everything else comes from this device's (customisable) shortcuts.
      const id = matchShortcut(comboFromEvent(e), shortcutStore.get());
      if (!id || !this.runShortcut(id)) return;
      e.preventDefault();
    };
    const keyup = (e: KeyboardEvent) => {
      if (e.key === " ") this.set({ spacePan: false });
    };
    const blur = () => this.set({ spacePan: false });
    window.addEventListener("keydown", keydown);
    window.addEventListener("keyup", keyup);
    window.addEventListener("blur", blur);
    this.cleanups.push(() => {
      window.removeEventListener("keydown", keydown);
      window.removeEventListener("keyup", keyup);
      window.removeEventListener("blur", blur);
    });
  }

  /* --------------------------------------------------------------- lasso */

  /** The lasso fill in progress: canvas-px points, drawn on the 2D overlay until release. */
  private lasso: { pointerId: number; pts: number[] } | null = null;
  private overlay: HTMLCanvasElement | null = null;
  private overlayRaf = 0;

  /** The 2D canvas laid over the artwork for tool previews (lasso outline). */
  setOverlay(canvas: HTMLCanvasElement | null) {
    this.overlay = canvas;
  }

  private beginLasso(e: PointerEvent) {
    if (this.state.readOnly || this.state.blocked || this.gesture || this.state.spacePan) return;
    // Palm rejection, as for brushes: after a pen, touch only navigates.
    if (e.pointerType === "touch" && (this.penSeen || this.touches.size > 1)) return;
    this.lasso = { pointerId: e.pointerId, pts: [] };
    try {
      this.canvas?.setPointerCapture(e.pointerId);
    } catch {
      /* synthetic */
    }
    e.preventDefault();
    this.addLassoPoint(e);
  }

  private addLassoPoint(e: { clientX: number; clientY: number }) {
    const r = this.renderer;
    if (!this.lasso || !r || !this.engine) return;
    const p = this.engine.viewToCanvas(r.camera, this.local(e));
    const pts = this.lasso.pts;
    const n = pts.length;
    if (n >= 2 && Math.abs(pts[n - 2] - p.x) < 0.25 && Math.abs(pts[n - 1] - p.y) < 0.25) return;
    if (n / 2 >= 10_000) return;
    pts.push(p.x, p.y);
  }

  private drawLassoOverlay() {
    if (this.overlayRaf) return;
    this.overlayRaf = requestAnimationFrame(() => {
      this.overlayRaf = 0;
      const c = this.overlay;
      const r = this.renderer;
      if (!c || !r || !this.engine) return;
      const dpr = renderDpr();
      const w = Math.round(c.clientWidth * dpr);
      const h = Math.round(c.clientHeight * dpr);
      if (c.width !== w || c.height !== h) {
        c.width = w;
        c.height = h;
      }
      const ctx = c.getContext("2d");
      if (!ctx) return;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, w, h);
      const pts = this.lasso?.pts;
      if (!pts || pts.length < 4) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.beginPath();
      for (let i = 0; i < pts.length; i += 2) {
        const v = this.engine.canvasToView(r.camera, { x: pts[i], y: pts[i + 1] });
        if (i === 0) ctx.moveTo(v.x, v.y);
        else ctx.lineTo(v.x, v.y);
      }
      ctx.closePath();
      const col = this.state.color;
      ctx.fillStyle = `rgba(${(col >> 16) & 255}, ${(col >> 8) & 255}, ${col & 255}, 0.45)`;
      ctx.fill("nonzero");
      ctx.lineWidth = 1.5;
      ctx.setLineDash([6, 4]);
      ctx.strokeStyle = "#101014";
      ctx.stroke();
      ctx.lineDashOffset = 6;
      ctx.strokeStyle = "#ffffff";
      ctx.stroke();
    });
  }

  private clearOverlay() {
    if (this.overlayRaf) cancelAnimationFrame(this.overlayRaf);
    this.overlayRaf = 0;
    const c = this.overlay;
    c?.getContext("2d")?.clearRect(0, 0, c.width, c.height);
  }

  cancelLasso() {
    if (!this.lasso) return;
    this.lasso = null;
    this.clearOverlay();
  }

  /** Release: fills the traced area on the selected layer as one undoable step. */
  private endLasso(commit: boolean) {
    const lasso = this.lasso;
    this.lasso = null;
    this.clearOverlay();
    if (!commit || !lasso || !this.engine || !this.store) return;
    const layerId = this.state.activeLayerId;
    if (!layerId || this.blockReason(layerId)) return;
    const op = this.engine.lassoFillOp(lasso.pts, this.state.color, this.opts.userId);
    if (!op) return;
    this.tx((tx) => tx.addOp(layerId, op));
    this.noteCommit();
    this.rememberColor();
    this.refreshDoc();
  }

  /* ---------------------------------------------------------- bucket fill */

  /** Press on the canvas: where the fill starts; dragging sets a gradient's direction. */
  private fillDrag: {
    pointerId: number;
    from: { x: number; y: number };
    to: { x: number; y: number };
    downView: { x: number; y: number };
    dragged: boolean;
  } | null = null;

  setFill(patch: Partial<FillSettings>) {
    const fill = { ...this.state.fill, ...patch };
    fill.tolerance = Math.max(0, Math.min(255, Math.round(fill.tolerance)));
    fill.expand = Math.max(0, Math.min(8, Math.round(fill.expand)));
    fill.soften = Math.max(0, Math.min(40, Math.round(fill.soften)));
    fill.gap = Math.max(0, Math.min(32, Math.round(fill.gap)));
    this.set({ fill });
    saveFillSettings(fill);
  }

  dismissToolNotice() {
    this.set({ toolNotice: null });
  }

  private beginFill(e: PointerEvent) {
    if (this.state.readOnly || this.state.blocked || this.gesture || this.state.spacePan) return;
    if (this.state.filling) return;
    if (e.pointerType === "touch" && (this.penSeen || this.touches.size > 1)) return;
    const r = this.renderer;
    if (!r || !this.engine) return;
    const view = this.local(e);
    const p = this.engine.viewToCanvas(r.camera, view);
    this.fillDrag = { pointerId: e.pointerId, from: p, to: p, downView: view, dragged: false };
    try {
      this.canvas?.setPointerCapture(e.pointerId);
    } catch {
      /* synthetic */
    }
    e.preventDefault();
  }

  private moveFill(e: { clientX: number; clientY: number }) {
    const d = this.fillDrag;
    const r = this.renderer;
    if (!d || !r || !this.engine) return;
    const view = this.local(e);
    d.to = this.engine.viewToCanvas(r.camera, view);
    if (Math.hypot(view.x - d.downView.x, view.y - d.downView.y) > 8) d.dragged = true;
    if (d.dragged && this.state.fill.style !== "solid") this.drawFillOverlay();
  }

  /** The gradient's direction while dragging: a line from the start, coloured end to end. */
  private drawFillOverlay() {
    if (this.overlayRaf) return;
    this.overlayRaf = requestAnimationFrame(() => {
      this.overlayRaf = 0;
      const c = this.overlay;
      const r = this.renderer;
      const d = this.fillDrag;
      if (!c || !r || !this.engine || !d) return;
      const dpr = renderDpr();
      const w = Math.round(c.clientWidth * dpr);
      const h = Math.round(c.clientHeight * dpr);
      if (c.width !== w || c.height !== h) {
        c.width = w;
        c.height = h;
      }
      const ctx = c.getContext("2d");
      if (!ctx) return;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, w, h);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const a = this.engine.canvasToView(r.camera, d.from);
      const b = this.engine.canvasToView(r.camera, d.to);
      const css = (v: number) => `#${v.toString(16).padStart(6, "0")}`;
      if (this.state.fill.style === "radial") {
        ctx.beginPath();
        ctx.arc(a.x, a.y, Math.hypot(b.x - a.x, b.y - a.y), 0, Math.PI * 2);
        ctx.setLineDash([6, 4]);
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = "#101014";
        ctx.stroke();
        ctx.setLineDash([]);
      }
      const g = ctx.createLinearGradient(a.x, a.y, b.x, b.y);
      g.addColorStop(0, css(this.state.color));
      g.addColorStop(1, css(this.state.secondaryColor));
      ctx.lineCap = "round";
      ctx.lineWidth = 7;
      ctx.strokeStyle = "#ffffff";
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
      ctx.lineWidth = 4;
      ctx.strokeStyle = g;
      ctx.stroke();
      for (const [p, col] of [
        [a, this.state.color],
        [b, this.state.secondaryColor],
      ] as const) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, 7, 0, Math.PI * 2);
        ctx.fillStyle = css(col);
        ctx.fill();
        ctx.lineWidth = 2.5;
        ctx.strokeStyle = "#ffffff";
        ctx.stroke();
      }
    });
  }

  cancelFill() {
    if (!this.fillDrag) return;
    this.fillDrag = null;
    this.clearOverlay();
  }

  private endFill(commit: boolean) {
    const d = this.fillDrag;
    this.fillDrag = null;
    this.clearOverlay();
    if (!commit || !d) return;
    void this.bucketFill(d.from, d.dragged ? d.to : undefined);
  }

  /**
   * Fills the area around `at` (judged on everything visible, all layers) with the colour, or
   * a gradient from the colour to the second colour, on the selected layer: one undo step.
   */
  async bucketFill(at: { x: number; y: number }, to?: { x: number; y: number }) {
    const r = this.renderer;
    const engine = this.engine;
    const layerId = this.state.activeLayerId;
    if (!r || !engine || !this.store || this.state.filling) return false;
    if (!layerId || this.blockReason(layerId)) return false;
    const W = this.opts.project.canvasWidth;
    const H = this.opts.project.canvasHeight;
    if (at.x < 0 || at.y < 0 || at.x >= W || at.y >= H) return false;
    this.set({ filling: true, toolNotice: null });
    try {
      await r.whenIdle();
      // What's visible, at full size (or as big as this browser allows).
      let img: Uint8Array | null = null;
      let iw = 0;
      let ih = 0;
      const info = r.exportTiles(
        1,
        (t) => {
          for (let y = 0; y < t.h; y++)
            img!.set(t.data.subarray(y * t.w * 4, (y + 1) * t.w * 4), ((t.y + y) * iw + t.x) * 4);
        },
        (size) => {
          iw = size.width;
          ih = size.height;
          img = new Uint8Array(iw * ih * 4);
        },
      );
      if (!info || !img) throw new Error("The canvas couldn't be read. Try again.");
      const k = iw / W;
      const flood = engine.floodMask(
        img,
        iw,
        ih,
        at.x * k,
        at.y * k,
        this.state.fill.tolerance,
        this.state.fill.gap * k,
      );
      if (!flood) return false;
      let mask = flood.mask;
      let bounds = flood.bounds;
      if (iw !== W || ih !== H) {
        // Very large canvas read at a smaller size: scale the area back up.
        const full = new Uint8Array(W * H);
        const x0 = Math.floor(bounds.x / k);
        const y0 = Math.floor(bounds.y / k);
        const x1 = Math.min(W, Math.ceil((bounds.x + bounds.w) / k));
        const y1 = Math.min(H, Math.ceil((bounds.y + bounds.h) / k));
        for (let y = y0; y < y1; y++) {
          const sy = Math.min(ih - 1, Math.floor(y * k));
          for (let x = x0; x < x1; x++)
            full[y * W + x] = mask[sy * iw + Math.min(iw - 1, Math.floor(x * k))];
        }
        mask = full;
        bounds = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
      }
      const f = this.state.fill;
      const { alpha, area } = engine.fillAlpha(mask, W, H, bounds, f.expand, f.soften);
      const px = engine.fillPixels(alpha, area, {
        ...f,
        color: this.state.color,
        color2: this.state.secondaryColor,
        opacity: 1,
        from: f.style === "radial" || to ? at : undefined,
        to,
      });
      const pieces = await engine.fillPieces(px, area, {
        author: this.opts.userId,
        color: this.state.color,
        tolerance: f.tolerance,
        soft: f.soften > 0,
        gap: f.gap,
      });
      if (!pieces.length || this.state.activeLayerId !== layerId || this.blockReason(layerId))
        return false;
      this.tx((tx) => {
        for (const p of pieces) tx.putBlobRef(p.hash, p.ref);
        for (const p of pieces) tx.addOp(layerId, p.op);
      });
      this.noteCommit();
      this.rememberColor();
      this.refreshDoc();
      return true;
    } catch (err) {
      this.set({
        toolNotice:
          err instanceof Error && err.name === "FillTooDetailedError"
            ? err.message
            : "That area couldn't be filled. Try again.",
      });
      if (!(err instanceof Error && err.name === "FillTooDetailedError"))
        console.error("fill failed", err);
      return false;
    } finally {
      this.set({ filling: false });
    }
  }

  /* ------------------------------------------------------------ perf HUD */

  /** `?perf=1`: collect renderer stats for the HUD. Call before start(). */
  enablePerf() {
    this.perfEnabled = true;
  }

  /* ---------------------------------------------------- test handle (?e2e=1) */

  private strokeCounts = {
    committed: 0,
    cancelled: 0,
    reasons: {} as Record<string, number>,
    recovered: {} as Record<string, number>,
  };
  private debugTileBudget: number | undefined;

  private readonly commitListeners = new Set<() => void>();

  /** A stroke, shape or fill of yours reached the document (counted once each). */
  private noteCommit() {
    this.strokeCounts.committed++;
    for (const cb of this.commitListeners) cb();
  }

  /** Calls `cb` after each stroke, shape or fill of yours is added (Impostor: one per turn). */
  onCommit(cb: () => void): () => void {
    this.commitListeners.add(cb);
    return () => this.commitListeners.delete(cb);
  }

  /**
   * `?e2e=1`: exposes `window.__dtStudio` for Playwright (stroke counts, document op count,
   * live-vs-rebuild frame comparison). Read-only views of this tab's own data; nothing here
   * reaches the server. `budget` forces a small tile budget to exercise eviction.
   */
  enableTestHandle(budget?: number) {
    this.debugTileBudget = budget;
    (window as unknown as { __dtStudio?: unknown }).__dtStudio = {
      counts: () => ({
        ...this.strokeCounts,
        reasons: { ...this.strokeCounts.reasons },
        recovered: { ...this.strokeCounts.recovered },
      }),
      opCount: () =>
        (this.store?.layers() ?? []).reduce((n, l) => n + (this.store?.ops(l.id).length ?? 0), 0),
      stats: () => this.renderer?.stats() ?? null,
      /** WebGL renderers alive on the page (this canvas and live previews). */
      glContexts: () => activeGlContexts(),
      whenIdle: () => this.renderer?.whenIdle(),
      frameSum: async () => {
        const r = this.renderer;
        if (!r) return null;
        await r.whenIdle();
        const d = r.readPixels().data;
        let sum = 0;
        for (let i = 0; i < d.length; i++) sum = (sum * 31 + d[i]) % 1_000_000_007;
        return sum;
      },
      liveVsRebuild: async () => {
        const r = this.renderer;
        const engine = this.engine;
        if (!r || !engine) return null;
        await r.whenIdle();
        const live = r.readPixels().data;
        r.rebuildAll();
        await r.whenIdle();
        const rebuilt = r.readPixels().data;
        return engine.diffFrames(live, rebuilt, 0);
      },
      thumbnailNow: () => this.renderer?.snapshot(512) !== null,
      /** Where canvas pixel (x, y) is on screen (client px). */
      toClient: (x: number, y: number) => {
        const r = this.renderer;
        if (!r || !this.engine || !this.canvas) return null;
        const v = this.engine.canvasToView(r.camera, { x, y });
        const b = this.canvas.getBoundingClientRect();
        return { x: v.x + b.left, y: v.y + b.top };
      },
      /** The colour shown at canvas pixel (x, y), as 0xRRGGBB. */
      colorAt: async (x: number, y: number) => {
        const r = this.renderer;
        if (!r || !this.engine) return null;
        await r.whenIdle();
        const v = this.engine.canvasToView(r.camera, { x, y });
        return r.pickColor(v.x, v.y);
      },
    };
  }

  subscribePerf = (l: Listener) => {
    this.perfListeners.add(l);
    return () => this.perfListeners.delete(l);
  };
  getPerf = () => this.perfSample;

  /** Throttled to ~4 updates a second so the HUD itself doesn't cost frames. */
  private onPerfFrame(stats: Engine.RendererStats, gpu: string) {
    const now = performance.now();
    const w = this.perfWindow;
    if (!w.t) w.t = now;
    w.frames++;
    if (now - w.t < 250) return;
    w.fps = (w.frames * 1000) / (now - w.t);
    w.t = now;
    w.frames = 0;
    this.perfSample = { stats, fps: w.fps, gpu };
    for (const l of this.perfListeners) l();
  }

  /* ---------------------------------------------------------- thumbnails */

  private scheduleThumbnail(ms: number) {
    if (this.state.readOnly || !this.opts.onThumbnail) return;
    if (this.thumbTimer) clearTimeout(this.thumbTimer);
    this.thumbTimer = setTimeout(() => {
      this.thumbTimer = null;
      // Never render a thumbnail mid-stroke; try again shortly.
      if (this.tool?.drawing) return this.scheduleThumbnail(1_000);
      void this.uploadThumbnail().catch((err) => console.warn("thumbnail upload failed", err));
    }, ms);
  }

  /* -------------------------------------------------------------- export */

  /** A small picture of the whole artwork (data URL), for the export preview. */
  previewImage(maxSide: number): string | null {
    const snap = this.renderer?.snapshot(maxSide);
    if (!snap) return null;
    const c = document.createElement("canvas");
    c.width = snap.w;
    c.height = snap.h;
    const ctx = c.getContext("2d");
    if (!ctx) return null;
    ctx.putImageData(new ImageData(new Uint8ClampedArray(snap.data), snap.w, snap.h), 0, 0);
    return c.toDataURL("image/png");
  }

  /**
   * The artwork as an image file at full quality: `scale` 1 gives one image pixel per
   * canvas pixel (rendered in pieces by the engine, not a screenshot). PNG and WebP keep
   * a transparent background transparent; JPEG has no transparency, so it gets white.
   * Shrinks to the browser's canvas limit if needed (`limited`).
   */
  async exportImage(opts: {
    format: ExportFormat;
    scale: number;
  }): Promise<{ blob: Blob; width: number; height: number; limited: boolean }> {
    const r = this.renderer;
    if (!r || this.state.status !== "ready") throw new Error("The canvas isn't ready yet.");
    // A stroke in progress isn't part of the artwork yet.
    for (let i = 0; i < 40 && this.tool?.drawing; i++)
      await new Promise((res) => setTimeout(res, 50));
    await r.whenIdle();
    let out: HTMLCanvasElement | null = null;
    let ctx: CanvasRenderingContext2D | null = null;
    let transparentBg = false;
    const info = r.exportTiles(
      opts.scale,
      (t) => {
        if (!out) throw new Error("export target missing");
        const px = new Uint8ClampedArray(
          t.data.buffer as ArrayBuffer,
          t.data.byteOffset,
          t.data.byteLength,
        );
        if (transparentBg) unpremultiply(px);
        ctx!.putImageData(new ImageData(px, t.w, t.h), t.x, t.y);
      },
      (size) => {
        out = document.createElement("canvas");
        out.width = size.width;
        out.height = size.height;
        ctx = out.getContext("2d");
        if (!ctx) throw new Error("This browser can't make an image that big.");
        transparentBg = size.transparent;
      },
    );
    if (!info || !out) throw new Error("The canvas couldn't be drawn. Try again.");
    let file: HTMLCanvasElement = out;
    if (opts.format === "jpeg" && info.transparent) {
      // JPEG has no transparency: put the artwork on white.
      const flat = document.createElement("canvas");
      flat.width = info.width;
      flat.height = info.height;
      const f = flat.getContext("2d")!;
      f.fillStyle = "#ffffff";
      f.fillRect(0, 0, info.width, info.height);
      f.drawImage(out, 0, 0);
      file = flat;
    }
    const type = `image/${opts.format}`;
    const quality = opts.format === "jpeg" ? 0.95 : opts.format === "webp" ? 1 : undefined;
    const blob = await new Promise<Blob | null>((res) => file.toBlob(res, type, quality));
    if (!blob) throw new Error("This browser couldn't save the image. Try PNG.");
    if (blob.type !== type)
      throw new Error(`This browser can't save ${opts.format.toUpperCase()}. Try PNG.`);
    return { blob, width: info.width, height: info.height, limited: info.limited };
  }

  /** Renders the artwork at ≤ 512 px and uploads it (WebP, PNG fallback). */
  private async uploadThumbnail() {
    const snap = this.renderer?.snapshot(512);
    if (!snap || !this.opts.onThumbnail || this.state.readOnly) return;
    this.thumbDirty = false;
    const c = document.createElement("canvas");
    c.width = snap.w;
    c.height = snap.h;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    // The frame is opaque (background or checkerboard drawn), so premultiplied = straight.
    ctx.putImageData(new ImageData(new Uint8ClampedArray(snap.data), snap.w, snap.h), 0, 0);
    const webp = await new Promise<Blob | null>((r) => c.toBlob(r, "image/webp", 0.85));
    const blob =
      webp?.type === "image/webp"
        ? webp
        : await new Promise<Blob | null>((r) => c.toBlob(r, "image/png"));
    if (blob) await this.opts.onThumbnail(blob);
  }
}

let gpuCache: string | null = null;
/** Unmasked GPU name when the browser exposes it (perf HUD only). */
function gpuName(canvas: HTMLCanvasElement): string {
  if (gpuCache !== null) return gpuCache;
  const gl = canvas.getContext("webgl2");
  const ext = gl?.getExtension("WEBGL_debug_renderer_info");
  gpuCache = gl
    ? String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER))
    : "unknown";
  return gpuCache;
}

export type ExportFormat = "png" | "jpeg" | "webp";

/** Premultiplied RGBA (what the GPU gives back) → straight RGBA (what images store). */
function unpremultiply(px: Uint8ClampedArray) {
  for (let i = 0; i < px.length; i += 4) {
    const a = px[i + 3];
    if (a === 0 || a === 255) continue;
    const k = 255 / a;
    px[i] = px[i] * k;
    px[i + 1] = px[i + 1] * k;
    px[i + 2] = px[i + 2] * k;
  }
}

const FILL_KEY = "dt-fill-v1";

function loadFillSettings(): FillSettings {
  try {
    if (typeof localStorage === "undefined") return { ...DEFAULT_FILL_SETTINGS };
    const raw = JSON.parse(
      localStorage.getItem(FILL_KEY) ?? "null",
    ) as Partial<FillSettings> | null;
    if (!raw || typeof raw !== "object") return { ...DEFAULT_FILL_SETTINGS };
    const num = (v: unknown, d: number, max: number) =>
      typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.min(max, v)) : d;
    return {
      style:
        raw.style === "linear" || raw.style === "radial" || raw.style === "solid"
          ? raw.style
          : DEFAULT_FILL_SETTINGS.style,
      tolerance: num(raw.tolerance, DEFAULT_FILL_SETTINGS.tolerance, 255),
      expand: num(raw.expand, DEFAULT_FILL_SETTINGS.expand, 8),
      soften: num(raw.soften, DEFAULT_FILL_SETTINGS.soften, 40),
      gap: num(raw.gap, DEFAULT_FILL_SETTINGS.gap, 32),
    };
  } catch {
    return { ...DEFAULT_FILL_SETTINGS };
  }
}

function saveFillSettings(f: FillSettings) {
  try {
    localStorage.setItem(FILL_KEY, JSON.stringify(f));
  } catch {
    /* private mode */
  }
}
