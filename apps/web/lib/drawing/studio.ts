import type * as Engine from "@drawtogether/engine";
import { FREE_LIMITS } from "@/lib/billing/plans";
import { exportScale } from "@/lib/billing/export-policy";
import { activeGlContexts, trackGlContext } from "./gl-budget";
import { renderDpr, renderMaxDpr } from "./pixel-ratio";
import { loadPenFeel, savePenFeel, penBrushParams, type PenFeel } from "./pen-feel";
import type { ProjectDTO } from "@/lib/projects/schemas";
import { epochLocalId } from "./epoch-recovery";
import type { RoomConnection } from "@/lib/rooms/connection";
import { CanvasRecoveryError, CanvasSync } from "./canvas-sync";
import { LiveSender, RemoteLiveLayer } from "./live-strokes";
import { acquireRealtime } from "@/lib/realtime/socket";
import { comboFromEvent, matchShortcut, shortcutStore, type ShortcutId } from "./shortcuts";
import { decodeImageInBrowser, ImageImportError, placement, prepareImage } from "./image-import";
import * as Sel from "./selection";
import {
  clipboard,
  clipToken,
  clipboardHolds,
  clipboardAssets,
  pasteOffset,
  pasteTargets,
  type Clip,
} from "./clipboard";
import { Pinch, TouchSet, wrapAngle } from "./touch-gesture";
import { drawTail, predictInkEnabled, tailAllowed, tailStyle } from "./predicted-ink";
import { readbackNoise, releaseCanvas } from "./browser-quirks";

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

export type ToolId =
  "select" | "brush" | "eraser" | "shape" | "lasso" | "fill" | "eyedropper" | "hand";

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
  shapeKind: Engine.ShapeKind;
  shapeFilled: boolean;
  shapeWidth: number;
  brushId: Engine.BrushPresetId;
  eraserId: Engine.BrushPresetId;
  /** Size (px) and opacity (0–1) of the current brush or eraser preset. */
  size: number;
  opacity: number;
  /**
   * Line smoothing, 0 (off) – 1 (strong), for every brush and eraser: steadier strokes while
   * drawing and a clean-up on lift (Engine BrushTool.stabilize). Kept in this browser.
   */
  smoothing: number;
  penFeel: PenFeel;
  /**
   * The eraser's reach: false (default) erases the selected layer only, true every visible,
   * unlocked layer (image layers excepted) in one stroke and one undo step
   * (Engine BrushTool.eraseAlso). Kept in this browser.
   */
  eraseAll: boolean;
  color: number;
  /** The second colour; X swaps it with the primary. */
  secondaryColor: number;
  recentColors: number[];
  /** Top layer first (UI order). */
  layers: Engine.LayerView[];
  layerLimit: number;
  activeLayerId: string | null;
  canUndo: boolean;
  canRedo: boolean;
  /** Camera scale (canvas px → CSS px). */
  zoom: number;
  /** View rotation in radians, clockwise, in (-π, π]; 0 = the canvas upright. View only. */
  rotation: number;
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
  /**
   * Room canvases: the server's message once the canvas's history is full, or null. The canvas
   * is read-only for the rest of the session; others' changes still show.
   */
  full: string | null;
  /**
   * Room canvases: how full the canvas's history is (1 = at its budget, when it stops taking
   * changes), as the server last said; null for solo canvases and until the server says.
   */
  historyUsed: number | null;
  fill: FillSettings;
  /** A bucket fill is being worked out. */
  filling: boolean;
  /** A short message about the last tool action (e.g. a fill that couldn't be made), or null. */
  toolNotice: string | null;
  /**
   * A layer was picked in the layers panel (clicked there, or focus is on its row): Delete
   * then removes that layer. Cleared by working on the canvas, switching tools or selecting.
   */
  layerPicked: boolean;
  /** The name of the layer just deleted from the keyboard (an Undo notice), or null. */
  layerDeleted: string | null;
  /** What the select tool has picked up (being moved, scaled or turned), or null. */
  selection: SelectionInfo | null;
  /** What the select tool picks from: every visible, unlocked layer, or the current one. */
  selectScope: "all" | "layer";
  /** Something has been copied (in this tab) that can be pasted. */
  canPaste: boolean;
  /** A picture is being prepared to add. */
  importing: boolean;
  /**
   * The first paint of a canvas with drawing on it: how many of the tiles in view are drawn.
   * The page covers the canvas with a preview until it's done (null: not painting).
   */
  painting: { done: number; total: number } | null;
};

/** Selected op ids by layer. */
type SelIds = Map<string, string[]>;
/** One layer's share of a selection. */
type SelPart = {
  layerId: string;
  ids: Set<string>;
  image: boolean;
  logicalCount?: number;
  /** The selected ops drawn on their own (the overlay shows this while they're hidden). */
  preview: { canvas: HTMLCanvasElement; x: number; y: number } | null;
};

export type SelectionInfo = {
  /** The layers it's on, bottom first. */
  layers: string[];
  /** How many things (strokes, shapes, fills, picture pieces) are selected. */
  count: number;
  /** A whole picture on an image layer. */
  image: boolean;
  /** Moved, scaled or turned since it was picked up. */
  changed: boolean;
  /** Saving the change. */
  busy: boolean;
};

const MAX_RECENT = 10;
/** Tools that put paint on the layer (and so can't be used on an image layer). */
const DRAWING_TOOLS = new Set<ToolId>(["brush", "eraser", "shape", "lasso", "fill"]);
export const IMAGE_LAYER_BLOCK = "Image layers can't be drawn on";
export const MAX_LAYERS = FREE_LIMITS.layers;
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
  /** Separate from relay/game locks, which must never clear a recovery restriction. */
  private recoveryReason: string | null = null;
  /** The canvas is full (see `StudioState.full`); like a lock, but nothing clears it. */
  private fullReason: string | null = null;
  private liveOverlay: HTMLCanvasElement | null = null;
  /**
   * Predicted ink (predicted-ink.ts): its own 2D canvas over the artwork, the latest
   * prediction from the input router (view px) and what the last frame showed (tests).
   * Never stored or sent.
   */
  private inkAhead: HTMLCanvasElement | null = null;
  private readonly inkPred = { on: false, rawX: 0, rawY: 0, x: 0, y: 0 };
  private inkRaf = 0;
  private inkStale: ReturnType<typeof setTimeout> | null = null;
  private inkDrawn = false;
  private lastTail: {
    from: { x: number; y: number };
    raw: { x: number; y: number };
    ahead: { x: number; y: number };
    width: number;
  } | null = null;
  private tailFrames = 0;
  /** Bumped by every start() and dispose(); stale async work from an earlier run stops. */
  private gen = 0;
  private sizes = new Map<Engine.BrushPresetId, number>();
  private opacities = new Map<Engine.BrushPresetId, number>();
  private brushSeq = 0;
  private fitted = false;
  private penSeen = false;
  private touches = new TouchSet();
  private gesture:
    | { kind: "pan"; startCam: Engine.Camera; startPt: { x: number; y: number } }
    | { kind: "pinch"; pinch: Pinch }
    | null = null;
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
      shapeKind: "line",
      shapeFilled: false,
      shapeWidth: 3,
      brushId: "ink",
      eraserId: "eraser",
      size: 8,
      opacity: 1,
      // Settings kept in this browser are read in start(), after the page has hydrated: the
      // first render must match the server's, which has no localStorage.
      smoothing: DEFAULT_SMOOTHING,
      penFeel: "default",
      eraseAll: false,
      color: 0x101014,
      secondaryColor: 0xffffff,
      recentColors: [],
      layers: [],
      layerLimit: FREE_LIMITS.layers,
      activeLayerId: null,
      canUndo: false,
      canRedo: false,
      zoom: 1,
      rotation: 0,
      pressure: "unknown",
      penNotice: false,
      readOnly: viewer,
      blocked: viewer ? "View only" : null,
      spacePan: false,
      sync: opts.room ? "loading" : "off",
      syncProblem: null,
      full: null,
      historyUsed: null,
      fill: { ...DEFAULT_FILL_SETTINGS },
      filling: false,
      toolNotice: null,
      layerPicked: false,
      layerDeleted: null,
      selection: null,
      selectScope: "all",
      canPaste: clipboard.get() !== null,
      importing: false,
      painting: null,
    };
  }

  setLayerLimit(limit: number) {
    this.set({ layerLimit: limit });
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
    this.recoveryReason = null;
    this.fullReason = null;
    // React may mount, clean up and mount again (Strict Mode in development): each start is a
    // fresh run, and anything still pending from an earlier run checks `live()` and stops.
    const gen = ++this.gen;
    const live = () => gen === this.gen;
    this.set({
      status: "loading",
      error: null,
      importing: false,
      filling: false,
      // Kept in this browser (see the constructor).
      smoothing: loadSmoothing(),
      penFeel: loadPenFeel(),
      eraseAll: loadEraseAll(),
      fill: loadFillSettings(),
      selectScope: loadSelectScope(),
    });
    this.canvas = canvas;
    this.set({ canPaste: clipboard.get() !== null });
    this.cleanups.push(clipboard.subscribe(() => this.set({ canPaste: clipboard.get() !== null })));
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
      const persistence = new engine.LocalPersistence(
        store.doc,
        epochLocalId(project.id, project.canvasEpoch ?? 0),
      );
      this.persistence = persistence;
      this.cleanups.push(persistence.onStatus((s) => this.set({ save: s })));
      const loadResult = await persistence.loaded;
      if (!live()) return;
      const local = engine.inspectDocument(store.doc, { allowEmpty: true });
      if (local.status !== "valid") {
        this.enterRecovery(
          "This canvas is read-only and needs recovery or a supported version. Your local artwork is unchanged.",
        );
        return;
      }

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
              epoch: project.canvasEpoch ?? 0,
              mode: room ? "room" : "solo",
              connection: room?.connection ?? null,
              canWrite: () =>
                this.opts.project.role !== "viewer" &&
                this.lock === null &&
                this.recoveryReason === null &&
                this.fullReason === null,
              onProblem: (p) => {
                if (!live()) return;
                if (p?.kind === "recovery") {
                  this.enterRecovery(p.message);
                  return;
                }
                if (p?.kind === "full") {
                  this.enterFull(p.message);
                  return;
                }
                this.set({
                  sync: p?.kind === "pending" ? "pending" : "live",
                  ...(p?.kind === "rejected" ? { syncProblem: p.message } : {}),
                });
              },
              onHistoryUsed: (used) => {
                if (live()) this.set({ historyUsed: used });
              },
            })
          : null;
      this.sync = sync;
      // Rooms, and canvases not on this device yet, wait for the server copy; a solo canvas
      // already here opens at once and syncs in the background.
      if (sync && (room || !store.initialized)) {
        try {
          serverSV = await sync.pull(); // 15 s inactivity timeout; progress may continue on slow links.
        } catch (error) {
          if (!live()) return;
          if (error instanceof CanvasRecoveryError || sync.recovery) {
            this.enterRecovery(sync.recovery?.message ?? (error as Error).message);
            return;
          }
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
      if (this.recoveryReason) return;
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
          decodeImage: decodeImageInBrowser,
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
      tool.stabilize = this.state.smoothing;
      tool.eraseAlso = () =>
        this.state.eraseAll ? (this.store?.layers() ?? []).map((l) => l.id) : [];
      tool.color = this.state.color;
      tool.color2 = this.state.secondaryColor;
      // Live strokes: yours go to the room as you draw (over the realtime service's socket
      // when it is on, else POST); theirs appear on the live overlay.
      const rt = room?.connection && !project.canvasEpoch ? acquireRealtime(room.roomId) : null;
      if (rt && room?.connection) {
        const conn = room.connection;
        // Others' strokes in progress also come over the socket (the service sends them to
        // it instead of publishing): into the room connection, which drops second copies.
        this.cleanups.push(
          rt.socket.onLive((s) => conn.receiveLive(s)),
          rt.release,
        );
        if (!this.state.readOnly && !project.canvasEpoch) rt.socket.warm(project.id);
      }
      const liveOut = room?.connection
        ? new LiveSender({
            // Fly's v1 grants carry no epoch. Keep new-generation previews on the existing
            // validated HTTP/SSE fallback until that protocol is extended and deployed.
            realtime: project.canvasEpoch ? undefined : rt?.socket,
            roomId: room.roomId,
            projectId: project.id,
            epoch: project.canvasEpoch ?? 0,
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
        // Yours: the brush's own (smoothed) samples, under the id the saved stroke will have.
        tool.onLive = (id, s, from, end) => liveOut.samples(id, s, from, end);
        // Whether the stroke whose first op is `id` is in the canvas.
        const saved = (id: string) => {
          for (const l of store.layers({ includeDeleted: true }))
            for (const o of store.ops(l.id)) if (o.id === id) return true;
          return false;
        };
        const remote = new RemoteLiveLayer({
          canvas: () => this.liveOverlay,
          camera: () => this.renderer?.camera ?? null,
          canvasToView: engine.canvasToView,
          person: room.person,
          maxDpr: this.opts.maxDpr,
          saved,
        });
        // Theirs: a preview hands over once its own stroke has arrived (by any path: the
        // live update or a catch-up) and the renderer has drawn it.
        const handOver = () => {
          const ids = remote.savedNow();
          if (ids.size === 0) return;
          void renderer.whenIdle().then(() => remote.settle(ids));
        };
        this.cleanups.push(
          room.connection.onLive(
            project.id,
            (s) => {
              if (!this.recoveryReason) remote.add(s);
            },
            project.canvasEpoch ?? 0,
          ),
          store.on("opsChanged", (e) => {
            // After the change is applied everywhere (the renderer listens too).
            if (!e.local) queueMicrotask(handOver);
          }),
          () => {
            tool.onLive = null;
          },
          () => remote.dispose(),
          () => liveOut.dispose(),
        );
      }
      let storage: Storage | null = null;
      try {
        storage = window.localStorage;
      } catch {
        /* blocked storage (Brave shields, Safari private mode): defaults */
      }
      const predict = predictInkEnabled(storage);
      const router = new engine.InputRouter(canvas, {
        renderer,
        tool,
        accept: (e) => this.acceptDraw(e),
        onPredict: predict ? (p) => this.onInkPredict(p) : undefined,
        onPenEvent: (e) => {
          if (e === "pressure-binary") this.set({ penNotice: true, pressure: "binary" });
          if (e === "pressure-real") this.set({ pressure: "real", penNotice: false });
        },
        onStroke: (r) => {
          if (r.committed) {
            this.noteCommit();
            if (r.recovered) {
              this.strokeCounts.recovered[r.recovered] =
                (this.strokeCounts.recovered[r.recovered] ?? 0) + 1;
              // Kept, not lost: noted so input problems on a device stay visible in development.
              if (process.env.NODE_ENV !== "production")
                console.info(`CanvasTogether: stroke kept after ${r.recovered}`, r);
            }
            this.rememberColor();
          } else {
            liveOut?.end();
            this.strokeCounts.cancelled++;
            const why = r.reason ?? "unknown";
            this.strokeCounts.reasons[why] = (this.strokeCounts.reasons[why] ?? 0) + 1;
            // Expected discards (the user's own Escape, undo, tool switch, pinch) stay quiet.
            if (process.env.NODE_ENV !== "production" && !USER_CANCELS.has(why))
              console.warn(`CanvasTogether: a stroke was discarded (${why})`, r);
          }
        },
        onError: (err) => console.error("drawing error", err),
      });
      this.router = router;
      this.cleanups.push(
        () => router.destroy(),
        () => this.clearInkAhead(),
      );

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
      if (!live() || this.recoveryReason) return;
      this.set({ status: "ready", loadResult, save: persistence.status });
      refresh();
      void this.firstPaint(live);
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
    this.cancelShape();
    this.stopFollow();
    const done = this.disposeRun();
    this.disposing = done.catch(() => {});
    return done;
  }

  private async disposeRun() {
    this.gen++;
    if (this.paintTimer) clearInterval(this.paintTimer);
    this.paintTimer = null;
    if (this.deletedTimer) clearTimeout(this.deletedTimer);
    this.deletedTimer = null;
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
    if (this.recoveryReason) return;
    if (reason) {
      this.router?.finish();
      this.cancelLasso();
      this.cancelShape();
      // Locked mid-move (a turn ended): what was moved so far is put down.
      if (this.session) void this.commitSelection();
    }
    const viewer = this.opts.project.role === "viewer";
    const readOnly =
      viewer ||
      this.store?.readOnly === true ||
      reason !== null ||
      this.recoveryReason !== null ||
      this.fullReason !== null;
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

  /** The 2D canvas for predicted ink: the short line ahead of your own stroke. */
  setInkAhead(canvas: HTMLCanvasElement | null) {
    this.inkAhead = canvas;
  }

  private onInkPredict(p: Engine.InkPrediction | null) {
    if (this.inkStale) clearTimeout(this.inkStale);
    this.inkStale = null;
    const pred = this.inkPred;
    if (!p) {
      pred.on = false;
      this.clearInkAhead();
      return;
    }
    pred.on = true;
    pred.rawX = p.rawX;
    pred.rawY = p.rawY;
    pred.x = p.x;
    pred.y = p.y;
    this.scheduleInkAhead();
    // The pen stopped: a point ahead of it would read as ink that never comes. Shortly after
    // the last move, draw the line only as far as the pen.
    if (p.x !== p.rawX || p.y !== p.rawY) {
      this.inkStale = setTimeout(() => {
        this.inkStale = null;
        if (!pred.on) return;
        pred.x = pred.rawX;
        pred.y = pred.rawY;
        this.scheduleInkAhead();
      }, 60);
    }
  }

  private scheduleInkAhead() {
    if (this.inkRaf) return;
    this.inkRaf = requestAnimationFrame(() => {
      this.inkRaf = 0;
      this.paintInkAhead();
    });
  }

  private paintInkAhead() {
    const c = this.inkAhead;
    const tool = this.tool;
    const r = this.renderer;
    const engine = this.engine;
    if (!c || !tool || !r || !engine) return;
    const dpr = renderDpr();
    const w = Math.round(c.clientWidth * dpr);
    const h = Math.round(c.clientHeight * dpr);
    if (c.width !== w || c.height !== h) {
      c.width = w;
      c.height = h;
      this.inkDrawn = false; // resizing cleared it
    }
    const ctx = c.getContext("2d");
    if (!ctx) return;
    if (this.inkDrawn) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, c.width, c.height);
      this.inkDrawn = false;
    }
    this.lastTail = null;
    const pred = this.inkPred;
    const brush = tool.brush;
    const dabs = tool.dabList;
    if (!pred.on || !tool.drawing || !brush || dabs.n === 0) return;
    if (!tailAllowed(brush.params, tool.stabilize)) return;
    const o = (dabs.n - 1) * engine.DAB_STRIDE;
    const from = engine.canvasToView(r.camera, { x: dabs.data[o], y: dabs.data[o + 1] });
    const width = 2 * dabs.data[o + 2] * r.camera.scale;
    const raw = { x: pred.rawX, y: pred.rawY };
    const ahead = { x: pred.x, y: pred.y };
    if (drawTail(ctx, dpr, from, width, raw, ahead, tailStyle(tool.color, brush.params))) {
      this.inkDrawn = true;
      this.tailFrames++;
      this.lastTail = { from, raw, ahead, width };
    }
  }

  private clearInkAhead() {
    if (this.inkRaf) cancelAnimationFrame(this.inkRaf);
    this.inkRaf = 0;
    if (this.inkStale) clearTimeout(this.inkStale);
    this.inkStale = null;
    this.lastTail = null;
    if (!this.inkDrawn) return;
    this.inkDrawn = false;
    const c = this.inkAhead;
    const ctx = c?.getContext("2d");
    if (!c || !ctx) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, c.width, c.height);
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

  private enterRecovery(message: string) {
    this.recoveryReason = message;
    // Cancel previews, never finish/commit an in-flight stroke or transform.
    this.router?.cancel("api");
    this.tool?.cancel();
    this.cancelLasso();
    this.cancelShape();
    this.cancelFill();
    this.cancelSelection();
    if (this.thumbTimer) clearTimeout(this.thumbTimer);
    this.thumbTimer = null;
    this.thumbDirty = false;
    this.set({
      status: "error",
      error: message,
      readOnly: true,
      canUndo: false,
      canRedo: false,
      blocked: message,
      syncProblem: message,
    });
  }

  /**
   * The room canvas is full: stop drawing (previews are cancelled, nothing in flight is
   * committed), keep showing the document and others' changes. Unlike recovery, not an error.
   */
  private enterFull(message: string) {
    if (this.fullReason || this.recoveryReason) return;
    this.fullReason = message;
    this.router?.cancel("api");
    this.tool?.cancel();
    this.cancelLasso();
    this.cancelShape();
    this.cancelFill();
    this.cancelSelection();
    this.set({
      full: message,
      readOnly: true,
      canUndo: false,
      canRedo: false,
      blocked: message,
    });
  }

  /** A deferred edit belongs to exactly one document/run and cannot outlive recovery. */
  private captureEdit(): (() => boolean) | null {
    const store = this.store;
    const gen = this.gen;
    const allowed = () =>
      this.gen === gen &&
      this.store === store &&
      this.recoveryReason === null &&
      this.fullReason === null &&
      !this.state.readOnly &&
      !store?.readOnly;
    return store && allowed() ? allowed : null;
  }

  private refreshDoc() {
    const store = this.store;
    if (!store || this.recoveryReason) return;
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
      readOnly:
        this.opts.project.role === "viewer" ||
        store.readOnly ||
        this.lock !== null ||
        this.recoveryReason !== null ||
        this.fullReason !== null,
      blocked: this.blockReason(active),
    });
  }

  private blockReason(layerId: string | null): string | null {
    if (this.recoveryReason) return this.recoveryReason;
    if (this.fullReason) return this.fullReason;
    if (this.opts.project.role === "viewer") return "View only";
    if (this.lock) return this.lock;
    if (this.store?.readOnly)
      return "This canvas was saved by a newer version of CanvasTogether and opens read-only";
    if (!layerId) return "Add a layer to draw";
    const l = this.store?.layer(layerId);
    if (l?.locked) return "This layer is locked";
    if (l && !l.visible) return "This layer is hidden";
    if (l?.kind === "image" && DRAWING_TOOLS.has(this.state.tool)) return IMAGE_LAYER_BLOCK;
    return null;
  }

  setActiveLayer(id: string | null, notify = true) {
    if (id !== this.state.activeLayerId) this.cancelShape();
    // "This layer": a selection belongs to its layer, so it's put down on switching.
    const sel = this.session;
    if (
      sel &&
      this.state.selectScope === "layer" &&
      !(sel.parts.length === 1 && sel.parts[0].layerId === id)
    )
      void this.commitSelection();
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
    if (!store || this.state.layers.length >= this.state.layerLimit) return;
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
    if (!store || !engine || this.state.layers.length >= this.state.layerLimit) return;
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
          ...(src.kind ? { kind: src.kind } : {}),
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
    // Anything selected on it is put down first (it's about to go).
    if (this.session?.parts.some((p) => p.layerId === id)) this.cancelSelection();
    this.tx((tx) => tx.deleteLayer(id));
    this.refreshDoc();
  }

  /** The layers panel picked a layer (click): it becomes current, and Delete removes it. */
  pickLayer(id: string) {
    this.setActiveLayer(id);
    if (!this.state.layerPicked) this.set({ layerPicked: true });
  }

  /** Back to working on the canvas: Delete no longer means the layer. */
  unpickLayer() {
    if (this.state.layerPicked) this.set({ layerPicked: false });
  }

  dismissLayerDeleted() {
    if (this.state.layerDeleted) this.set({ layerDeleted: null });
  }

  /**
   * Deletes a layer (the current one by default) with an Undo notice: Delete or Backspace on
   * a layer picked in the panel, ⌘/Ctrl + Delete, the layer menu, the canvas menu. False when
   * there's nothing to delete.
   */
  removeLayer(id: string | null = this.state.activeLayerId): boolean {
    if (!id || this.state.readOnly) return false;
    const layer = this.state.layers.find((l) => l.id === id);
    if (!layer) return false;
    if (this.state.layers.length <= 1) {
      this.set({ toolNotice: "A canvas needs at least one layer." });
      return true;
    }
    this.deleteLayer(id);
    this.set({ layerDeleted: layer.name });
    if (this.deletedTimer) clearTimeout(this.deletedTimer);
    this.deletedTimer = setTimeout(() => this.dismissLayerDeleted(), 6000);
    return true;
  }

  private deletedTimer: ReturnType<typeof setTimeout> | null = null;

  /** Moves a layer up (toward the top) or down in the stack. */
  moveLayer(id: string, dir: 1 | -1) {
    const bottomUp = this.store?.layers() ?? [];
    const i = bottomUp.findIndex((l) => l.id === id);
    const to = i + dir;
    if (i < 0 || to < 0 || to >= bottomUp.length) return;
    this.tx((tx) => tx.moveLayer(id, to));
    this.refreshDoc();
  }

  /** Moves a layer to a place in the list as shown (0 = top), e.g. after dragging it. */
  moveLayerTo(id: string, topIndex: number) {
    const bottomUp = this.store?.layers() ?? [];
    const i = bottomUp.findIndex((l) => l.id === id);
    const to = Math.min(bottomUp.length - 1, Math.max(0, bottomUp.length - 1 - topIndex));
    if (i < 0 || i === to || this.state.readOnly) return;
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
    this.cancelShape();
    // While something is selected, undo steps back through its moves first.
    if (this.session) {
      if (this.session.history.length) {
        this.session.m = this.session.history.pop()!;
        this.selectionChanged();
        return;
      }
      this.cancelSelection();
    }
    this.store?.undo();
    this.refreshDoc();
  }

  redo() {
    if (this.state.readOnly) return;
    this.router?.cancel("redo");
    this.cancelLasso();
    this.cancelShape();
    if (this.session) void this.commitSelection();
    this.store?.redo();
    this.refreshDoc();
  }

  /* --------------------------------------------------------------- tools */

  setTool(tool: ToolId) {
    if (this.state.readOnly && tool !== "hand") return;
    // Choosing the tool already in use changes nothing (B while drawing with the brush).
    if (tool === this.state.tool) return;
    this.pickRequest++;
    const leavingShapes = this.state.tool === "shape";
    this.unpickLayer();
    // A stroke in progress is kept as drawn, then the new tool takes over.
    this.router?.finish();
    if (this.lasso) this.endLasso(true);
    this.cancelShape();
    this.cancelFill();
    // Leaving the select tool puts the selection down where it is.
    if (this.session) void this.commitSelection();
    this.marquee = null;
    const preset = tool === "eraser" ? this.state.eraserId : this.state.brushId;
    this.set({
      tool,
      size: this.sizes.get(preset) ?? this.state.size,
      opacity: this.opacities.get(preset) ?? this.state.opacity,
    });
    this.set({ blocked: this.blockReason(this.state.activeLayerId) });
    if (this.canvas) this.canvas.style.cursor = "";
    void this.applyBrush();
    const last = this.lastShape;
    if (
      tool === "select" &&
      leavingShapes &&
      last?.gen === this.gen &&
      !this.blockReason(last.layerId)
    ) {
      this.beginSelection(new Map([[last.layerId, [last.id]]]));
    }
  }

  setPreset(id: Engine.BrushPresetId) {
    const p = this.engine?.BRUSH_PRESETS.find((b) => b.id === id);
    if (!p) return;
    this.cancelShape();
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

  setSmoothing(v: number) {
    const smoothing = Math.min(1, Math.max(0, Math.round(v * 100) / 100));
    if (this.tool) this.tool.stabilize = smoothing;
    this.set({ smoothing });
    saveSmoothing(smoothing);
  }

  setPenFeel(feel: PenFeel) {
    if (feel !== "light" && feel !== "default" && feel !== "firm") return;
    this.set({ penFeel: feel });
    savePenFeel(feel);
    void this.applyBrush();
  }

  /** Eraser: the selected layer only (false) or every visible, unlocked layer (true). */
  setEraseAll(on: boolean) {
    this.set({ eraseAll: on });
    saveFlag(ERASE_ALL_KEY, on);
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
    const tool = this.tool;
    const gen = this.gen;
    if (!engine || !tool) return;
    const presetId = this.currentPreset();
    const preset = engine.brushPreset(presetId);
    const seq = ++this.brushSeq;
    const params = {
      ...preset.params,
      size: this.sizes.get(presetId) ?? preset.params.size,
      opacity: this.opacities.get(presetId) ?? preset.params.opacity,
    };
    const penParams = penBrushParams(params, this.state.penFeel);
    const [prepared, penPrepared] = await Promise.all([
      engine.prepareBrush(params),
      penParams === params ? Promise.resolve(null) : engine.prepareBrush(penParams),
    ]);
    if (seq !== this.brushSeq || this.tool !== tool || this.gen !== gen) return;
    tool.brush = prepared;
    tool.penBrush = penPrepared;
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
  /** What "fit" frames when it's more than the canvas (a group's drawings laid out beside it,
   * starting at the canvas's top-left), or null for the canvas. */
  private fitArea: { w: number; h: number } | null = null;
  setFitArea(area: { w: number; h: number } | null) {
    const same = area?.w === this.fitArea?.w && area?.h === this.fitArea?.h;
    this.fitArea = area;
    if (!same && (this.fittedView || !this.fitted)) this.fit();
  }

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
    let minX = 0,
      minY = 0,
      maxX = m.width,
      maxY = m.height;
    if (!this.fitArea && this.store) {
      for (const layer of this.store.layers()) {
        if (layer.kind !== "image" || !layer.visible || layer.opacity <= 0) continue;
        const bounds = this.engine.opsBounds(this.knownOps(layer.id));
        if (!bounds) continue;
        minX = Math.min(minX, bounds[0]);
        minY = Math.min(minY, bounds[1]);
        maxX = Math.max(maxX, bounds[0] + bounds[2]);
        maxY = Math.max(maxY, bounds[1] + bounds[3]);
      }
    }
    const area = this.fitArea ?? { w: maxX - minX, h: maxY - minY };
    const cam = this.engine.fitCamera({ w: box.w, h: box.h }, area, pad);
    this.setCamera(
      this.engine.panBy(cam, box.x - minX * cam.scale, box.y - minY * cam.scale),
      true,
    );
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

  /**
   * Turns the view by `deg` degrees (positive: clockwise) around its middle, landing on 15°
   * steps. Only the view turns: the artwork, other people's views and exports don't.
   */
  rotateBy(deg: number) {
    const r = this.renderer;
    if (!r || !this.engine) return;
    const v = r.viewport;
    const next = r.camera.rotation + (deg * Math.PI) / 180;
    const cam = this.engine.rotateAt(r.camera, { x: v.cssW / 2, y: v.cssH / 2 }, next, true);
    this.setCamera({ ...cam, rotation: wrapAngle(cam.rotation) });
  }

  /** Puts the canvas upright again, turning around the view's middle. */
  resetRotation() {
    const r = this.renderer;
    if (!r || !this.engine || r.camera.rotation === 0) return;
    const v = r.viewport;
    this.setCamera(this.engine.rotateAt(r.camera, { x: v.cssW / 2, y: v.cssH / 2 }, 0));
  }

  private setCamera(c: Engine.Camera, fromFit = false) {
    if (this.session || this.marquee) this.drawSelectionOverlay();
    if (!fromFit) this.fittedView = false;
    this.renderer?.setCamera(c);
    const patch: Partial<StudioState> = {};
    if (Math.abs(c.scale - this.state.zoom) > 1e-6) patch.zoom = c.scale;
    const rotation = wrapAngle(c.rotation ?? 0);
    if (Math.abs(rotation - this.state.rotation) > 1e-6) patch.rotation = rotation;
    if (patch.zoom !== undefined || patch.rotation !== undefined) this.set(patch);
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
    // The router asks before the studio's own pointerdown runs: note the finger first, so a
    // finger that was lost earlier can't make this one look like the second of a pinch.
    if (e.pointerType === "touch") this.noteTouchDown(e);
    if (this.state.spacePan || this.gesture) return false;
    // Palm rejection: once a pen has been used, touch is for gestures only.
    if (e.pointerType === "touch" && (this.penSeen || this.touches.size > 1)) return false;
    return true;
  }

  /**
   * Lists a finger that went down on the canvas. A primary touch means no other finger is on
   * the screen, so fingers still listed were lost (their pointerup went elsewhere or never
   * came) and are dropped, together with a pinch they were part of.
   */
  private noteTouchDown(e: PointerEvent) {
    if (
      this.touches.down(e.pointerId, this.local(e), e.isPrimary) &&
      this.gesture?.kind === "pinch"
    )
      this.gesture = null;
  }

  /** A finger lifted or was cancelled, on the canvas or anywhere else. */
  private forgetTouch(id: number) {
    if (!this.touches.up(id)) return;
    const g = this.gesture;
    if (g?.kind !== "pinch" || !g.pinch.ids.includes(id)) return;
    // Two or more fingers left (a third was down): carry on with them from here, no jump.
    if (this.touches.size >= 2) this.beginPinch();
    else this.gesture = null;
  }

  /** No finger is on the canvas any more (the last touch ended): nothing can still be listed. */
  private forgetAllTouches() {
    // A finger moving the view (touch after a pen) is one of them.
    if (this.panPointer !== null && this.touches.has(this.panPointer)) this.endPan();
    this.touches.clear();
    if (this.gesture?.kind === "pinch") this.gesture = null;
  }

  private endPan() {
    this.panPointer = null;
    if (this.gesture?.kind === "pan") this.gesture = null;
  }

  /**
   * The canvas's page box, read at most once per frame: two-finger gestures and tool drags
   * ask for it on every pointer event, and each read can force a layout. Layout changes
   * (resize, rotation, the on-screen keyboard) take effect from the next frame anyway.
   */
  private rectCache: { left: number; top: number } | null = null;

  private local(e: { clientX: number; clientY: number }) {
    let r = this.rectCache;
    if (!r) {
      const b = this.canvas!.getBoundingClientRect();
      r = this.rectCache = { left: b.left, top: b.top };
      requestAnimationFrame(() => {
        this.rectCache = null;
      });
    }
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private bindGestures(canvas: HTMLCanvasElement) {
    const capture = (id: number) => {
      try {
        canvas.setPointerCapture(id);
      } catch {
        /* synthetic, or the pointer is already gone */
      }
    };
    const down = (e: PointerEvent) => {
      if (this.shapeDrag?.pointerId === e.pointerId) this.endShape(true);
      this.unpickLayer();
      // Starting to draw or move around ends the first-paint cover at once.
      if (this.state.painting) this.endFirstPaint();
      if (e.pointerType === "touch") {
        this.noteTouchDown(e);
        // Every finger's pointerup comes back to the canvas, even when it lifts over a
        // toolbar or panel drawn on top of it.
        capture(e.pointerId);
        // Two fingers: cancel any stroke the first finger started and pinch instead. More
        // fingers join nothing (the pinch keeps its two).
        if (this.touches.size >= 2) {
          if (this.gesture?.kind !== "pinch") {
            this.router?.cancel("pinch");
            this.beginPinch();
          }
          e.preventDefault();
          return;
        }
      }
      const panning =
        this.state.tool === "hand" ||
        this.state.spacePan ||
        e.button === 1 ||
        (e.pointerType === "touch" && this.penSeen);
      if (panning && this.panPointer === null && !this.gesture) {
        this.panPointer = e.pointerId;
        this.gesture = { kind: "pan", startCam: this.renderer!.camera, startPt: this.local(e) };
        capture(e.pointerId);
        e.preventDefault();
        return;
      }
      if (this.state.tool === "select" && (e.button === 0 || e.pointerType !== "mouse")) {
        this.selectDown(e);
        return;
      }
      if (this.state.tool === "shape" && (e.button === 0 || e.pointerType !== "mouse")) {
        this.beginShape(e);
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
      if (e.pointerType === "touch") this.touches.move(e.pointerId, this.local(e));
      if (this.shapeDrag && e.pointerId === this.shapeDrag.pointerId) {
        this.moveShape(e);
        return;
      }
      if (this.fillDrag && e.pointerId === this.fillDrag.pointerId) {
        this.moveFill(e);
        return;
      }
      if (this.state.tool === "select" && this.selectMove(e)) return;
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
      } else if (g.kind === "pinch" && g.pinch.ids.includes(e.pointerId)) {
        const a = this.touches.get(g.pinch.ids[0]);
        const b = this.touches.get(g.pinch.ids[1]);
        if (a && b) this.setCamera(g.pinch.camera(this.engine, a, b));
      }
    };
    const up = (e: PointerEvent) => {
      if (e.pointerType === "touch") this.forgetTouch(e.pointerId);
      if (this.lasso && e.pointerId === this.lasso.pointerId) {
        if (e.type === "pointerup") this.addLassoPoint(e);
        this.endLasso(e.type === "pointerup");
      }
      if (this.shapeDrag && e.pointerId === this.shapeDrag.pointerId) {
        if (e.type === "pointerup") this.moveShape(e);
        this.endShape(e.type === "pointerup");
        // This pointerup belongs to creation, never to a marquee left over from selection.
        if (e.pointerId === this.panPointer) this.endPan();
        return;
      }
      this.selectUp(e);
      if (this.fillDrag && e.pointerId === this.fillDrag.pointerId) {
        if (e.type === "pointerup") this.moveFill(e);
        this.endFill(e.type === "pointerup");
      }
      if (e.pointerId === this.panPointer) this.endPan();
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
    // A finger's pointerup can land somewhere else (its capture was released mid-gesture, or
    // the browser retargeted it): the window still hears it. Capture phase, so a handler that
    // stops propagation on the way can't hide it.
    const lifted = (e: PointerEvent) => {
      if (e.target === canvas) return; // the canvas's own handler has it
      up(e);
    };
    const outsideMove = (e: PointerEvent) => {
      if (e.target === canvas) return;
      const id = e.pointerId;
      if (
        this.shapeDrag?.pointerId === id ||
        this.lasso?.pointerId === id ||
        this.fillDrag?.pointerId === id ||
        this.selDrag?.pointerId === id ||
        this.marquee?.pointerId === id ||
        this.panPointer === id ||
        (this.gesture?.kind === "pinch" && this.gesture.pinch.ids.includes(id))
      )
        move(e);
    };
    const blurred = () => {
      this.endShape(true);
      if (this.lasso) this.endLasso(true);
      if (this.fillDrag) this.endFill(true);
      this.selDrag = null;
      this.marquee = null;
      this.endPan();
      this.forgetAllTouches();
    };
    // Touch events stay with the element a touch started on, whatever pointer capture does:
    // when none of the canvas's touches is left, no finger can still be listed.
    const touchEnd = (e: TouchEvent) => {
      if (e.targetTouches.length === 0 && this.touches.size > 0) this.forgetAllTouches();
    };
    canvas.addEventListener("pointerdown", down);
    canvas.addEventListener("pointermove", move);
    canvas.addEventListener("pointerup", up);
    canvas.addEventListener("pointercancel", up);
    canvas.addEventListener("wheel", wheel, { passive: false });
    canvas.addEventListener("touchend", touchEnd, { passive: true });
    canvas.addEventListener("touchcancel", touchEnd, { passive: true });
    window.addEventListener("pointerup", lifted, true);
    window.addEventListener("pointercancel", lifted, true);
    window.addEventListener("pointermove", outsideMove, true);
    window.addEventListener("blur", blurred);
    this.cleanups.push(() => {
      canvas.removeEventListener("pointerdown", down);
      canvas.removeEventListener("pointermove", move);
      canvas.removeEventListener("pointerup", up);
      canvas.removeEventListener("pointercancel", up);
      canvas.removeEventListener("wheel", wheel);
      canvas.removeEventListener("touchend", touchEnd);
      canvas.removeEventListener("touchcancel", touchEnd);
      window.removeEventListener("pointerup", lifted, true);
      window.removeEventListener("pointercancel", lifted, true);
      window.removeEventListener("pointermove", outsideMove, true);
      window.removeEventListener("blur", blurred);
    });
  }

  private beginPinch() {
    this.cancelLasso();
    this.cancelShape();
    if (this.marquee) {
      this.marquee = null;
      this.drawSelectionOverlay();
    }
    if (this.selDrag && this.session) {
      this.session.m = this.selDrag.m0;
      this.selDrag = null;
      this.selectionChanged();
    }
    const [ia, ib] = this.touches.ids();
    const a = this.touches.get(ia)!;
    const b = this.touches.get(ib)!;
    this.panPointer = null;
    this.gesture = { kind: "pinch", pinch: new Pinch([ia, ib], this.renderer!.camera, a, b) };
    // Cancelling the first finger's stroke released its capture: take every finger back, so
    // each lift is seen here wherever it happens.
    for (const id of this.touches.ids()) {
      try {
        this.canvas?.setPointerCapture(id);
      } catch {
        /* synthetic, or already gone */
      }
    }
  }

  /** Runs a shortcut's action; false for ones the page handles (export, shortcut list). */
  /** True: handled (the key's default is stopped); "default": handled, default kept. */
  private runShortcut(id: ShortcutId): boolean | "default" {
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
      case "rotateLeft":
        this.rotateBy(-15);
        return true;
      case "rotateRight":
        this.rotateBy(15);
        return true;
      case "resetRotation":
        this.resetRotation();
        return true;
      case "select":
      case "brush":
      case "eraser":
      case "shape":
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
      case "selectAll":
        if (this.state.readOnly) return false;
        this.selectAll();
        return true;
      case "duplicate":
        if (!this.session) return false;
        void this.duplicateSelection();
        return true;
      case "copy":
        if (!this.session) return false;
        void this.copySelection();
        return true;
      case "cut":
        if (!this.session || this.state.readOnly) return false;
        void this.cutSelection();
        return true;
      case "paste":
        // Left to the browser's paste event (it knows what's on the system clipboard: a
        // picture copied elsewhere is added as an image). Some browsers send none for a page
        // without a text field: then the selection is pasted from here.
        if (!clipboard.get() || this.state.readOnly) return false;
        if (this.pasteFallback) clearTimeout(this.pasteFallback);
        this.pasteFallback = setTimeout(() => {
          this.pasteFallback = null;
          void this.pasteClip();
        }, 120);
        return "default";
      case "deleteSelection":
        if (this.session) {
          this.deleteSelection();
          return true;
        }
        {
          // Nothing selected on the canvas, but a layer picked in the panel (clicked, or
          // keyboard focus on its row): that layer goes.
          const focused =
            typeof document !== "undefined"
              ? (document.activeElement?.closest?.("[data-layer-id]") as HTMLElement | null)
              : null;
          if (focused?.dataset.layerId) return this.removeLayer(focused.dataset.layerId);
          if (this.state.layerPicked) return this.removeLayer();
          return false;
        }
      case "deleteLayer":
        return this.removeLayer();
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
        this.cancelShape();
        this.cancelFill();
        if (this.marquee) {
          this.marquee = null;
          this.drawSelectionOverlay();
        } else if (this.session) this.cancelSelection();
        return;
      }
      // A selection: Enter puts it down, the arrow keys nudge it (Shift: 10 px).
      if (this.session && !e.metaKey && !e.ctrlKey && !e.altKey) {
        if (k === "enter") {
          e.preventDefault();
          void this.commitSelection();
          return;
        }
        const step = e.shiftKey ? 10 : 1;
        const nudge: Record<string, [number, number]> = {
          arrowleft: [-step, 0],
          arrowright: [step, 0],
          arrowup: [0, -step],
          arrowdown: [0, step],
        };
        if (nudge[k]) {
          e.preventDefault();
          this.nudgeSelection(...nudge[k]);
          return;
        }
      }
      // Everything else comes from this device's (customisable) shortcuts.
      const id = matchShortcut(comboFromEvent(e), shortcutStore.get());
      const done = id ? this.runShortcut(id) : false;
      if (done === true) e.preventDefault();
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

  /* ------------------------------------------------------------ first paint */

  private paintTimer: ReturnType<typeof setInterval> | null = null;

  /**
   * A canvas opened with lots on it is built tile by tile; rather than show that, the page
   * covers it (a preview and a progress bar) and the renderer gets more time per frame, until
   * everything in view is drawn (at most 12 s; a press on the canvas ends it too).
   */
  private async firstPaint(live: () => boolean) {
    const r = this.renderer;
    if (!r || typeof r.paintProgress !== "function") return;
    // Let the first resize and fit land, so "in view" means the real view.
    await new Promise((res) =>
      typeof requestAnimationFrame === "function"
        ? requestAnimationFrame(() => res(null))
        : setTimeout(res, 16),
    );
    if (!live() || this.renderer !== r) return;
    const p0 = r.paintProgress();
    if (p0.total === 0 || p0.done >= p0.total) return;
    r.setRasterBudget(28);
    this.set({ painting: p0 });
    this.paintTimer = setInterval(() => {
      if (!live() || !this.state.painting) return;
      const p = r.paintProgress();
      if (p.done !== this.state.painting.done || p.total !== this.state.painting.total)
        this.set({ painting: p });
    }, 100);
    await Promise.race([r.whenIdle(), new Promise((res) => setTimeout(res, 12_000))]);
    if (live()) this.endFirstPaint();
  }

  private endFirstPaint() {
    if (this.paintTimer) clearInterval(this.paintTimer);
    this.paintTimer = null;
    this.renderer?.setRasterBudget(6);
    if (this.state.painting) this.set({ painting: null });
  }

  /* ------------------------------------------------------------- selection */

  /**
   * What the select tool holds: some ops, on one layer or several (`parts`, bottom layer
   * first), and the one transform they've been given so far. Nothing is written until it's
   * put down (Done, Enter, another tool, a click elsewhere): then the ops are replaced by
   * transformed ones, on every layer, in one undo step.
   */
  private pickRequest = 0;
  private session: {
    parts: SelPart[];
    /** Their bounds on the canvas before any change. */
    base: Sel.Rect;
    m: Sel.Affine;
    /** Earlier transforms, for undo while still selected. */
    history: Sel.Affine[];
  } | null = null;
  /** A selection being put down: still drawn on the overlay until the new ops are on screen. */
  private settling: NonNullable<Studio["session"]> | null = null;
  /** Whose ops the renderer is hiding right now. */
  private hiddenFor: NonNullable<Studio["session"]> | null = null;
  private marquee: {
    pointerId: number;
    start: Sel.Pt;
    now: Sel.Pt;
    startView: Sel.Pt;
    mode: "replace" | "add" | "remove";
  } | null = null;
  private selDrag: {
    pointerId: number;
    kind: Sel.DragKind;
    start: Sel.Pt;
    m0: Sel.Affine;
  } | null = null;

  private viewAffine(): Sel.Affine | null {
    return this.viewMatrix();
  }

  private toCanvas(e: { clientX: number; clientY: number }): Sel.Pt | null {
    const r = this.renderer;
    if (!r || !this.engine) return null;
    return this.engine.viewToCanvas(r.camera, this.local(e));
  }

  /**
   * The layers the select tool picks from, bottom first: every visible, unlocked layer
   * ("All layers"), or only the current one ("This layer").
   */
  private selectableLayers(): string[] {
    const store = this.store;
    if (!store) return [];
    const ok = (id: string) => {
      const r = this.blockReason(id);
      return (!r || r === IMAGE_LAYER_BLOCK) && (store.layer(id)?.opacity ?? 0) > 0;
    };
    if (this.state.selectScope === "layer") {
      const id = this.state.activeLayerId;
      return id && ok(id) ? [id] : [];
    }
    return store
      .layers()
      .map((l) => l.id)
      .filter(ok);
  }

  /** Bottom-first order of some layers (as they stack now). */
  private inLayerOrder(ids: Iterable<string>): string[] {
    const want = new Set(ids);
    return (this.store?.layers() ?? []).map((l) => l.id).filter((id) => want.has(id));
  }

  setSelectScope(scope: "all" | "layer") {
    if (scope === this.state.selectScope) return;
    this.set({ selectScope: scope });
    saveSelectScope(scope);
  }

  private knownOps(layerId: string): Engine.KnownOp[] {
    const engine = this.engine;
    if (!engine || !this.store) return [];
    return this.store
      .ops(layerId)
      .filter((o) => engine.classifyOp(o).cls === "known") as Engine.KnownOp[];
  }

  private transformCtx(): Engine.TransformCtx {
    const store = this.store!;
    const r = this.renderer;
    return {
      brushOf: (h) => store.brush(h),
      blobRef: (h) => store.blobRef(h),
      patchImage: (h) => r?.patchImage(h) ?? null,
    };
  }

  private selectDown(e: PointerEvent) {
    if (this.state.readOnly || this.gesture || this.state.spacePan) return;
    if (e.pointerType === "touch" && (this.penSeen || this.touches.size > 1)) return;
    const view = this.viewAffine();
    const p = this.toCanvas(e);
    if (!view || !p) return;
    const capture = () => {
      try {
        this.canvas?.setPointerCapture(e.pointerId);
      } catch {
        /* synthetic */
      }
    };
    e.preventDefault();
    const s = this.session;
    const add = e.shiftKey;
    const remove = e.altKey;
    if (s && !add && !remove) {
      const v = this.local(e);
      const handle = Sel.hitHandle(
        Sel.handlesInView(s.base, s.m, view),
        v,
        e.pointerType === "mouse" ? 10 : 22,
      );
      const kind: Sel.DragKind | null =
        handle ?? (Sel.insideFrame(s.base, s.m, view, v) ? "move" : null);
      if (kind) {
        this.selDrag = { pointerId: e.pointerId, kind, start: p, m0: s.m };
        capture();
        return;
      }
    }
    if (!this.selectableLayers().length) {
      const reason = this.blockReason(this.state.activeLayerId);
      this.set({
        toolNotice:
          this.state.selectScope === "layer" && reason
            ? `${reason}: pick another layer to select on.`
            : "Nothing to select: every layer is hidden or locked.",
      });
      return;
    }
    this.marquee = {
      pointerId: e.pointerId,
      start: p,
      now: p,
      startView: this.local(e),
      mode: add ? "add" : remove ? "remove" : "replace",
    };
    capture();
    this.drawSelectionOverlay();
  }

  /** Handles a move for the select tool; true when it was ours. */
  private selectMove(e: PointerEvent): boolean {
    const p = this.toCanvas(e);
    if (!p) return false;
    if (this.marquee && e.pointerId === this.marquee.pointerId) {
      this.marquee.now = p;
      this.drawSelectionOverlay();
      return true;
    }
    const s = this.session;
    const d = this.selDrag;
    if (s && d && e.pointerId === d.pointerId) {
      s.m = Sel.dragTransform(d.kind, s.base, d.m0, d.start, p, {
        free: e.shiftKey,
        snap: e.shiftKey,
      });
      this.selectionChanged();
      return true;
    }
    // Hovering: show what a press would do.
    if (e.pointerType === "mouse" && this.canvas && !this.gesture) {
      const view = this.viewAffine();
      let cursor = "";
      if (s && view) {
        const v = this.local(e);
        const h = Sel.hitHandle(Sel.handlesInView(s.base, s.m, view), v, 10);
        const turn = (Math.atan2(view[1], view[0]) * 180) / Math.PI + this.engine!.rotationOf(s.m);
        if (h) cursor = Sel.handleCursor(h, turn);
        else if (Sel.insideFrame(s.base, s.m, view, v)) cursor = "move";
      }
      this.canvas.style.cursor = cursor;
    }
    return false;
  }

  private selectUp(e: PointerEvent) {
    const d = this.selDrag;
    if (d && e.pointerId === d.pointerId) {
      this.selDrag = null;
      const s = this.session;
      if (s && s.m.some((v, i) => v !== d.m0[i])) {
        s.history.push(d.m0);
        if (s.history.length > 100) s.history.shift();
      }
      return;
    }
    const mq = this.marquee;
    if (!mq || e.pointerId !== mq.pointerId) return;
    this.marquee = null;
    this.drawSelectionOverlay();
    if (e.type !== "pointerup") return;
    const end = this.toCanvas(e) ?? mq.now;
    if (!this.renderer) return;
    const v = this.local(e);
    const dragged = Math.hypot(v.x - mq.startView.x, v.y - mq.startView.y) > 4;
    // A click picks what's under the pointer (a small area, so thin lines are easy to hit).
    const scale = this.renderer.camera.scale || 1;
    const rect = dragged
      ? Sel.rectFrom(mq.start, end)
      : { x: end.x - 6 / scale, y: end.y - 6 / scale, w: 12 / scale, h: 12 / scale };
    void this.applyMarquee(rect, mq.mode, !dragged);
  }

  private async applyMarquee(rect: Sel.Rect, mode: "replace" | "add" | "remove", click = false) {
    const request = ++this.pickRequest;
    const engine = this.engine;
    const store = this.store;
    const canCommit = this.captureEdit();
    if (!engine || !store || !canCommit) return;
    // Adding to (or taking from) a selection that was already changed: put it down first,
    // then carry on with the new ops it became.
    let current: SelIds = new Map();
    if (this.session && mode !== "replace") {
      current = (await this.commitSelection({ keep: true })) ?? new Map();
    } else if (this.session) await this.commitSelection();
    if (!canCommit() || request !== this.pickRequest) return;
    const picked: SelIds = new Map();
    const layers = this.inLayerOrder([...this.selectableLayers(), ...current.keys()]);
    const pickable = new Set(this.selectableLayers());
    const clicked = new Map<string, Set<string>>();
    if (click) {
      for (const layerId of [...layers].reverse()) {
        if (!pickable.has(layerId)) continue;
        const ops = this.knownOps(layerId);
        const hit = engine.pickOps(ops, rect, this.transformCtx());
        if (!hit.size) continue;
        clicked.set(
          layerId,
          store.layer(layerId)?.kind === "image" ? new Set(ops.map((o) => o.id)) : hit,
        );
        break;
      }
    }
    for (const layerId of layers) {
      const cur = new Set(current.get(layerId) ?? []);
      let hit = new Set<string>();
      if (pickable.has(layerId)) {
        const ops = this.knownOps(layerId);
        hit = click
          ? (clicked.get(layerId) ?? new Set())
          : engine.opsInRect(ops, rect, this.transformCtx());
        // A picture is one thing: touching any of it picks all of it.
        if (store.layer(layerId)?.kind === "image" && hit.size) hit = new Set(ops.map((o) => o.id));
      }
      const ids =
        mode === "add"
          ? new Set([...cur, ...hit])
          : mode === "remove"
            ? new Set([...cur].filter((id) => !hit.has(id)))
            : hit;
      if (ids.size) picked.set(layerId, [...ids]);
    }
    if (picked.size) this.beginSelection(picked);
  }

  /** Picks up some ops (layer id → op ids). */
  private beginSelection(picked: SelIds) {
    this.pickRequest++;
    this.unpickLayer();
    const engine = this.engine;
    const r = this.renderer;
    const store = this.store;
    if (!engine || !r || !store) return;
    const parts: SelPart[] = [];
    const all: Engine.KnownOp[] = [];
    for (const layerId of this.inLayerOrder(picked.keys())) {
      const want = new Set(picked.get(layerId));
      const ops = this.knownOps(layerId).filter((o) => want.has(o.id));
      if (!ops.length) continue;
      all.push(...ops);
      parts.push({
        layerId,
        ids: new Set(ops.map((o) => o.id)),
        image: store.layer(layerId)?.kind === "image",
        logicalCount:
          store.layer(layerId)?.kind === "image"
            ? 1
            : engine.selectionItemCount(ops, this.transformCtx()),
        preview: null,
      });
    }
    const b = engine.opsBounds(all);
    if (!b || !parts.length) return;
    // A little room around what's selected (6 px on screen), so thin lines get a frame that
    // can be grabbed inside.
    const pad = 6 / (r.camera.scale || 1);
    const session: NonNullable<Studio["session"]> = {
      parts,
      base: {
        x: b[0] - pad,
        y: b[1] - pad,
        w: Math.max(1, b[2]) + pad * 2,
        h: Math.max(1, b[3]) + pad * 2,
      },
      m: [...Sel.IDENTITY],
      history: [],
    };
    this.session = session;
    this.publishSelection();
    this.drawSelectionOverlay();
    // Draw each layer's selected ops on their own; once all are ready, the overlay shows
    // them moving and the layers leave them out (all at once, so nothing blinks).
    void Promise.all(
      parts.map(async (part) => {
        // A failed/empty GPU preview must never replace visible artwork with a blank overlay.
        const img = await r.renderOps(part.layerId, part.ids).catch(() => null);
        if (!img) return null;
        let painted = false;
        for (let i = 3; i < img.data.length; i += 4) {
          if (img.data[i] !== 0) {
            painted = true;
            break;
          }
        }
        if (!painted) return null;
        const c = document.createElement("canvas");
        c.width = img.w;
        c.height = img.h;
        const ctx = c.getContext("2d");
        if (!ctx) return null;
        const px = new Uint8ClampedArray(img.data);
        unpremultiply(px);
        ctx.putImageData(new ImageData(px, img.w, img.h), 0, 0);
        return { canvas: c, x: img.x, y: img.y };
      }),
    ).then((previews) => {
      if (this.session !== session) return;
      // A layer whose preview couldn't be drawn (too big, GPU busy) keeps showing its ops
      // where they are: better than moving an invisible selection around.
      parts.forEach((part, i) => (part.preview = previews[i]));
      if (!parts.some((p) => p.preview)) return;
      // Hiding happens in drawSelectionOverlay, after that frame has drawn the replacement.
      this.drawSelectionOverlay();
    });
  }

  private publishSelection(busy = false) {
    const s = this.session;
    this.set({
      selection: s
        ? {
            layers: s.parts.map((p) => p.layerId),
            count: s.parts.reduce((n, p) => n + (p.logicalCount ?? (p.image ? 1 : p.ids.size)), 0),
            image: s.parts.length === 1 && s.parts[0].image,
            changed: !Sel.isIdentity(s.m),
            busy,
          }
        : null,
    });
  }

  /** The selection's ids by layer. */
  private static idsOf(s: NonNullable<Studio["session"]>): SelIds {
    return new Map(s.parts.map((p) => [p.layerId, [...p.ids]]));
  }

  private selectionChanged() {
    this.drawSelectionOverlay();
    const s = this.session;
    if (s && this.state.selection && this.state.selection.changed !== !Sel.isIdentity(s.m))
      this.publishSelection();
  }

  private unhide(s: NonNullable<Studio["session"]>) {
    if (this.hiddenFor !== s) return;
    this.hiddenFor = null;
    for (const p of s.parts) this.renderer?.setHiddenOps(p.layerId, null);
  }

  /** Drops the selection without changing anything. */
  cancelSelection() {
    this.pickRequest++;
    const s = this.session;
    if (!s) return;
    this.session = null;
    this.selDrag = null;
    this.unhide(s);
    this.publishSelection();
    this.drawSelectionOverlay();
  }

  /**
   * Puts the selection down: the ops are replaced by transformed ones, on every layer they're
   * on, in one undo step. Returns the ids the selection has now (the new ops, by layer), or
   * null when there was none. With `keep`, the overlay isn't cleared (a new selection follows
   * at once).
   */
  async commitSelection(opts: { keep?: boolean } = {}): Promise<SelIds | null> {
    const s = this.session;
    const engine = this.engine;
    const store = this.store;
    if (!s || !engine || !store) return null;
    this.session = null;
    this.selDrag = null;
    if (Sel.isIdentity(s.m) || this.state.readOnly) {
      this.unhide(s);
      this.publishSelection();
      this.drawSelectionOverlay();
      return Studio.idsOf(s);
    }
    const canCommit = this.captureEdit();
    if (!canCommit) return null;
    // Keep drawing it where it was put until the new ops are on screen.
    this.settling = s;
    this.set({
      selection: null,
    });
    const results: { layerId: string; done: Engine.Replacement[] }[] = [];
    try {
      for (const part of s.parts) {
        const ops = this.knownOps(part.layerId).filter((o) => part.ids.has(o.id));
        const reps = await engine.transformOps(ops, s.m, this.transformCtx());
        results.push({ layerId: part.layerId, done: reps });
      }
    } catch (err) {
      console.error("transform failed", err);
      results.length = 0;
    }
    if (!canCommit()) {
      if (this.store === store) {
        this.unhide(s);
        if (this.settling === s) this.settling = null;
      }
      return null;
    }
    // Someone else may have removed some meanwhile: skip those.
    for (const r of results) {
      const ok = new Set(this.knownOps(r.layerId).map((o) => o.id));
      r.done = r.done.filter((x) => ok.has(x.oldId));
    }
    let wrote = false;
    try {
      if (results.some((r) => r.done.length) && canCommit()) {
        store.transact("local", (tx) => {
          for (const r of results)
            for (const x of r.done)
              tx.replaceOp(r.layerId, x.oldId, x.op, x.brush ? { brush: x.brush } : {});
        });
        wrote = true;
      }
    } catch (err) {
      console.error("transform failed", err);
      this.set({ toolNotice: "Couldn't move that. Try a smaller selection." });
    }
    this.unhide(s);
    if (wrote) {
      this.noteCommit();
      this.refreshDoc();
      // Put down wholly outside the artboard: nothing is lost (it's kept in the drawing, and
      // shows again once moved back), but say so, or it looks deleted.
      const meta = store.meta;
      const corners = Sel.frameInView(s.base, s.m, Sel.IDENTITY);
      const out =
        meta &&
        (corners.every((p) => p.x <= 0) ||
          corners.every((p) => p.y <= 0) ||
          corners.every((p) => p.x >= meta.width) ||
          corners.every((p) => p.y >= meta.height));
      if (out)
        this.set({
          toolNotice: s.parts.every((p) => p.image)
            ? "Image placed outside the canvas as a reference. Fit shows it; exports include only the canvas."
            : "That's off the canvas now. It's kept: Select all brings it back.",
        });
    }
    const finish = () => {
      if (this.settling !== s) return;
      this.settling = null;
      this.drawSelectionOverlay();
    };
    // Wait (briefly) for the new ops to be drawn, so nothing flickers.
    void Promise.race([
      this.renderer?.whenIdle() ?? Promise.resolve(),
      new Promise((r) => setTimeout(r, 1500)),
    ]).then(finish);
    if (!opts.keep) this.drawSelectionOverlay();
    return wrote
      ? new Map(
          results.filter((r) => r.done.length).map((r) => [r.layerId, r.done.map((x) => x.op.id)]),
        )
      : Studio.idsOf(s);
  }

  /** Removes the selected things (one undo step). */
  deleteSelection() {
    const s = this.session;
    if (!s || !this.store) return;
    this.session = null;
    this.selDrag = null;
    this.tx((tx) => {
      for (const part of s.parts) {
        const ok = new Set(this.knownOps(part.layerId).map((o) => o.id));
        for (const id of part.ids) if (ok.has(id)) tx.removeOp(part.layerId, id);
      }
    });
    this.unhide(s);
    this.noteCommit();
    this.publishSelection();
    this.drawSelectionOverlay();
    this.refreshDoc();
  }

  /** Copies the selection a little down and right, and selects the copy. */
  async duplicateSelection() {
    const engine = this.engine;
    const store = this.store;
    const canCommit = this.captureEdit();
    if (!engine || !store || !this.session || !canCommit) return;
    const picked = await this.commitSelection({ keep: true });
    if (!canCommit() || !picked?.size) return;
    const scale = this.renderer?.camera.scale || 1;
    const offset = Math.max(4, Math.round(16 / scale));
    const copies: { layerId: string; reps: Engine.Replacement[] }[] = [];
    try {
      for (const [layerId, ids] of picked) {
        const want = new Set(ids);
        const ops = this.knownOps(layerId).filter((o) => want.has(o.id));
        const reps = await engine.transformOps(
          ops,
          [1, 0, 0, 1, offset, offset],
          this.transformCtx(),
          { author: this.opts.userId },
        );
        copies.push({ layerId, reps });
      }
    } catch (err) {
      console.error("duplicate failed", err);
      return;
    }
    if (!canCommit()) return;
    let wrote = false;
    this.tx((tx) => {
      for (const c of copies)
        for (const r of c.reps) tx.addOp(c.layerId, r.op, r.brush ? { brush: r.brush } : {});
      wrote = true;
    });
    if (!wrote) return;
    this.noteCommit();
    this.refreshDoc();
    this.beginSelection(new Map(copies.map((c) => [c.layerId, c.reps.map((r) => r.op.id)])));
  }

  /* -------------------------------------------------------- copy & paste */

  /** Ctrl/⌘+V: pasted from the keyboard if the browser sends no paste event. */
  private pasteFallback: ReturnType<typeof setTimeout> | null = null;

  /**
   * Copies the selection as it is now (moved, scaled, turned) to this tab's clipboard; it
   * stays selected. True when something was copied.
   */
  async copySelection(): Promise<boolean> {
    const s = this.session;
    const engine = this.engine;
    const store = this.store;
    if (!s || !engine || !store) return false;
    const request = clipboard.beginCopy();
    const gen = this.gen;
    const live = () => this.gen === gen && this.store === store && this.session === s;
    const current = () => live() && clipboard.isLatest(request);
    const id = engine.newId();
    const matrix = [...s.m] as Engine.Affine;
    const ctx = this.transformCtx();
    // Snapshot the selection before the first await; a later run must not supply its ops.
    const selected = s.parts.map((part) => ({
      ...part,
      ops: this.knownOps(part.layerId).filter((o) => part.ids.has(o.id)),
    }));
    // transformOps cannot preserve raster erase semantics. Reject the whole copy
    // before transforming, so Cut cannot delete originals after a partial copy.
    if (selected.some((part) => part.ops.some((op) => op.k === "raster" && op.erase))) {
      this.set({
        toolNotice:
          "This selection contains raster erase records that Copy cannot preserve. Nothing was copied or cut.",
      });
      return false;
    }
    const parts: Clip["parts"] = [];
    const brushes: Clip["brushes"] = {};
    const all: Engine.KnownOp[] = [];
    try {
      for (const part of selected) {
        let ops = part.ops;
        if (!Sel.isIdentity(matrix)) {
          const reps = await engine.transformOps(ops, matrix, ctx);
          if (!current()) return false;
          for (const r of reps) if (r.brush) brushes[r.brush.hash] = r.brush.params;
          ops = reps.map((r) => r.op);
        }
        for (const o of ops)
          if (o.k === "stroke" && !brushes[o.brush]) {
            const b = store.brush(o.brush);
            if (b) brushes[o.brush] = b;
          }
        if (!ops.length) continue;
        const copied = structuredClone(ops);
        all.push(...copied);
        parts.push({ layerId: part.layerId, image: part.image, ops: copied });
      }
    } catch (err) {
      if (!current()) return false;
      console.error("copy failed", err);
      this.set({ toolNotice: "Couldn't copy that. Try a smaller selection." });
      return false;
    }
    const b = engine.opsBounds(all);
    if (!current() || !parts.length || !b) return false;
    const clip: Clip = {
      id,
      canvasId: this.opts.project.id,
      parts,
      brushes,
      bounds: { x: b[0], y: b[1], w: b[2], h: b[3] },
      pastes: 0,
    };
    if (!clipboard.publish(request, clip) || !current()) return false;
    // Preparation may outlive user activation: denied OS access is harmless; the app's
    // clipboard still works. Never write a marker before knowing this copy is current.
    void clipboard.writeSystem(
      request,
      () => this.gen === gen && this.store === store,
      async () => {
        if (!navigator.clipboard?.writeText) throw new Error("System clipboard unavailable");
        await navigator.clipboard.writeText(clipToken(clip));
      },
    );
    return true;
  }

  /** Copies the selection, then removes it (one undo step brings it back). */
  async cutSelection(): Promise<boolean> {
    if (this.state.readOnly || !this.session) return false;
    const session = this.session;
    if (!(await this.copySelection()) || this.session !== session) return false;
    this.deleteSelection();
    return true;
  }

  /**
   * The browser's paste (Ctrl/⌘+V, Edit › Paste). True when it was this tab's selection and
   * was pasted; false leaves the clipboard to others (a picture becomes an image layer).
   */
  pasteFromSystem(text: string | null, hasFiles: boolean): boolean {
    if (this.pasteFallback) clearTimeout(this.pasteFallback);
    this.pasteFallback = null;
    const clip = clipboard.get();
    if (!clip || this.state.readOnly) return false;
    let holds = clipboardHolds(text, hasFiles, clip);
    // The marker never reached the system clipboard: what's there may be older than the copy.
    if (holds === "other" && !hasFiles && !clipboard.onSystem(clip)) holds = "unknown";
    if (holds === "other") return false;
    void this.pasteClip();
    return true;
  }

  /**
   * Pastes what was copied: on the layers it came from (same canvas) or on the current layer,
   * a little down and right of the original, or in the middle of the screen when that's out
   * of view. The copy is selected, ready to be moved. One undo step.
   */
  async pasteClip(): Promise<boolean> {
    const clip = clipboard.get();
    const engine = this.engine;
    const store = this.store;
    const r = this.renderer;
    const canCommit = this.captureEdit();
    if (!clip || !engine || !store || !r || !canCommit || this.state.readOnly) return false;
    if (this.state.tool !== "select") this.setTool("select");
    if (this.session) await this.commitSelection();
    if (!canCommit()) return false;
    const layers = store.layers().map((l) => {
      const why = this.blockReason(l.id);
      return { id: l.id, image: l.kind === "image", editable: !why || why === IMAGE_LAYER_BLOCK };
    });
    const where = pasteTargets(clip, this.opts.project.id, layers, this.state.activeLayerId);
    if ("reason" in where) {
      this.set({ toolNotice: where.reason });
      return false;
    }
    // What's on screen, in canvas px (the view may be turned: its corners' bounds).
    const c = this.canvas;
    const corners = c
      ? [
          { x: 0, y: 0 },
          { x: c.clientWidth, y: 0 },
          { x: c.clientWidth, y: c.clientHeight },
          { x: 0, y: c.clientHeight },
        ].map((p) => engine.viewToCanvas(r.camera, p))
      : [];
    const xs = corners.map((p) => p.x);
    const ys = corners.map((p) => p.y);
    const visible = corners.length
      ? {
          x: Math.min(...xs),
          y: Math.min(...ys),
          w: Math.max(...xs) - Math.min(...xs),
          h: Math.max(...ys) - Math.min(...ys),
        }
      : { x: 0, y: 0, w: store.meta?.width ?? 0, h: store.meta?.height ?? 0 };
    const step = Math.max(4, Math.round(16 / (r.camera.scale || 1)));
    const nth = clip.canvasId === this.opts.project.id ? clip.pastes + 1 : 1;
    const { dx, dy } = pasteOffset(clip.bounds, visible, nth, step);
    const ctx: Engine.TransformCtx = {
      ...this.transformCtx(),
      brushOf: (h) => store.brush(h) ?? clip.brushes[h],
    };
    const copies: { layerId: string; reps: Engine.Replacement[] }[] = [];
    let skipped = 0;
    let assetSkipped = 0;
    const checkedAssets = new Map<string, Engine.BlobRef>();
    try {
      for (let i = 0; i < clip.parts.length; i++) {
        const part = clip.parts[i];
        const eligible: Engine.KnownOp[] = [];
        for (const op of part.ops) {
          const assets = await clipboardAssets(op, engine, ctx.blobRef);
          if (!canCommit()) return false;
          if (assets.status !== "available") {
            assetSkipped++;
            continue;
          }
          for (const [hash, ref] of assets.refs) checkedAssets.set(hash, ref);
          eligible.push(op);
        }
        const reps = eligible.length
          ? await engine.transformOps(eligible, [1, 0, 0, 1, dx, dy], ctx, {
              author: this.opts.userId,
            })
          : [];
        skipped += part.ops.length - reps.length;
        // Strokes from another canvas bring their brush along.
        for (const rep of reps)
          if (rep.op.k === "stroke" && !rep.brush && !store.brush(rep.op.brush)) {
            const params = clip.brushes[rep.op.brush];
            if (params) rep.brush = await engine.prepareBrush(params);
          }
        copies.push({ layerId: where.targets[i], reps });
      }
    } catch (err) {
      console.error("paste failed", err);
      this.set({ toolNotice: "Couldn't paste that." });
      return false;
    }
    if (!canCommit()) return false;
    // Asset maps may have changed while hashing/transforming. No await between this
    // final identity check and the transaction that uses those exact references.
    if ([...checkedAssets].some(([hash, ref]) => store.blobRef(hash) !== ref)) {
      this.set({
        toolNotice:
          "The picture data changed while preparing Paste. Nothing was pasted; try again.",
      });
      return false;
    }
    if (!copies.some((c) => c.reps.length)) {
      this.set({
        toolNotice: assetSkipped
          ? "Nothing pasted: required image or mask data is missing, invalid, or unsupported on this canvas. The originals are unchanged."
          : skipped
            ? "Fills and pictures can only be pasted on the canvas they came from."
            : "Nothing to paste.",
      });
      return false;
    }
    let wrote = false;
    this.tx((tx) => {
      for (const c of copies)
        for (const x of c.reps) tx.addOp(c.layerId, x.op, x.brush ? { brush: x.brush } : {});
      wrote = true;
    });
    if (!wrote) return false;
    clip.pastes = nth;
    this.noteCommit();
    this.refreshDoc();
    const picked: SelIds = new Map();
    for (const c of copies) {
      if (!c.reps.length) continue;
      picked.set(c.layerId, [...(picked.get(c.layerId) ?? []), ...c.reps.map((x) => x.op.id)]);
    }
    this.beginSelection(picked);
    if (assetSkipped || skipped)
      this.set({
        toolNotice: assetSkipped
          ? "Some items were skipped because their image or mask data is missing, invalid, or unsupported on this canvas. The originals are unchanged."
          : "Unsupported items were left out. The originals are unchanged.",
      });
    return true;
  }

  /**
   * Selects everything on every visible, unlocked layer ("All layers") or on the current one
   * ("This layer"), and switches to the select tool.
   */
  selectAll() {
    if (this.state.readOnly || !this.selectableLayers().length) return;
    if (this.state.tool !== "select") this.setTool("select");
    const canCommit = this.captureEdit();
    if (!canCommit) return;
    void (async () => {
      if (this.session) await this.commitSelection({ keep: true });
      if (!canCommit()) return;
      const picked: SelIds = new Map();
      for (const layerId of this.selectableLayers()) {
        const ids = this.knownOps(layerId).map((o) => o.id);
        if (ids.length) picked.set(layerId, ids);
      }
      if (picked.size) this.beginSelection(picked);
      else
        this.set({
          toolNotice:
            this.state.selectScope === "layer"
              ? "Nothing on this layer to select yet."
              : "Nothing to select yet.",
        });
    })();
  }

  flipSelection(axis: "h" | "v") {
    const s = this.session;
    if (!s) return;
    s.history.push(s.m);
    s.m = Sel.flip(s.base, s.m, axis);
    this.selectionChanged();
  }

  rotateSelection(deg: number) {
    const s = this.session;
    if (!s) return;
    s.history.push(s.m);
    s.m = Sel.turn(s.base, s.m, deg);
    this.selectionChanged();
  }

  nudgeSelection(dx: number, dy: number) {
    const s = this.session;
    if (!s) return;
    s.history.push(s.m);
    s.m = Sel.mul(Sel.translate(dx, dy), s.m);
    this.selectionChanged();
  }

  /** The colour under a point of the page (right-click "Pick colour here"). */
  pickColorAt(clientX: number, clientY: number) {
    const p = this.local({ clientX, clientY });
    const c = this.renderer?.pickColor(p.x, p.y);
    if (c !== null && c !== undefined) this.setColor(c);
  }

  private selectionRaf = 0;

  private drawSelectionOverlay() {
    if (this.selectionRaf) return;
    this.selectionRaf = requestAnimationFrame(() => {
      this.selectionRaf = 0;
      const c = this.overlay;
      const r = this.renderer;
      const engine = this.engine;
      if (!c || !r || !engine) return;
      // An older selection RAF must not clear a newer shape/fill/lasso preview.
      if (this.shapeDrag || this.lasso || this.fillDrag) return;
      const dpr = renderDpr();
      const w = Math.round(c.clientWidth * dpr);
      const h = Math.round(c.clientHeight * dpr);
      if (w <= 0 || h <= 0) return;
      if (c.width !== w || c.height !== h) {
        c.width = w;
        c.height = h;
      }
      const ctx = c.getContext("2d");
      if (!ctx) return;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, w, h);
      const view = this.viewAffine();
      if (!view) return;
      const toView = (p: Sel.Pt) => Sel.ap(view, p);
      // Contents: what's selected (or being put down), where it's been moved to.
      for (const s of [this.settling, this.session]) {
        if (!s) continue;
        const m = Sel.mul(view, s.m);
        for (const part of s.parts) {
          if (!part.preview) continue;
          const layer = this.store?.layer(part.layerId);
          if (!layer?.visible) continue;
          ctx.save();
          ctx.setTransform(dpr * m[0], dpr * m[1], dpr * m[2], dpr * m[3], dpr * m[4], dpr * m[5]);
          ctx.globalAlpha = layer.opacity;
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = "high";
          ctx.drawImage(part.preview.canvas, part.preview.x, part.preview.y);
          ctx.restore();
        }
      }
      const current = this.session;
      if (current && this.hiddenFor !== current && current.parts.some((p) => p.preview)) {
        this.hiddenFor = current;
        for (const part of current.parts) {
          if (part.preview) r.setHiddenOps(part.layerId, part.ids);
        }
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const dashed = (pts: Sel.Pt[]) => {
        ctx.beginPath();
        pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
        ctx.closePath();
        ctx.lineWidth = 1.5;
        ctx.setLineDash([6, 4]);
        ctx.lineDashOffset = 0;
        ctx.strokeStyle = "#101014";
        ctx.stroke();
        ctx.lineDashOffset = 6;
        ctx.strokeStyle = "#ffffff";
        ctx.stroke();
        ctx.setLineDash([]);
      };
      const mq = this.marquee;
      if (mq) {
        const a = mq.start;
        const b = mq.now;
        const pts = [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }].map(toView);
        ctx.fillStyle = "rgba(43, 106, 255, 0.08)";
        ctx.beginPath();
        pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
        ctx.fill();
        dashed(pts);
      }
      const s = this.session;
      if (!s) return;
      const frame = Sel.frameInView(s.base, s.m, view);
      dashed(frame);
      const handles = Sel.handlesInView(s.base, s.m, view);
      const top = Sel.ap(Sel.mul(view, s.m), { x: s.base.x + s.base.w / 2, y: s.base.y });
      const rot = handles.find((hh) => hh.id === "rotate")!;
      ctx.beginPath();
      ctx.moveTo(top.x, top.y);
      ctx.lineTo(rot.x, rot.y);
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = "#101014";
      ctx.stroke();
      for (const hd of handles) {
        ctx.beginPath();
        if (hd.id === "rotate") ctx.arc(hd.x, hd.y, 7, 0, Math.PI * 2);
        else ctx.rect(hd.x - 5.5, hd.y - 5.5, 11, 11);
        ctx.fillStyle = hd.id === "rotate" ? "#2b6aff" : "#ffffff";
        ctx.fill();
        ctx.lineWidth = 1.5;
        ctx.strokeStyle = "#101014";
        ctx.stroke();
      }
    });
  }

  /* ---------------------------------------------------------- add image */

  /** Move a selected photo beside the artboard without re-encoding any of its pixels. */
  async placeReferenceImage() {
    const s = this.session,
      engine = this.engine,
      store = this.store;
    const canCommit = this.captureEdit();
    if (!s || s.parts.length !== 1 || !s.parts[0].image || !engine || !store || !canCommit) return;
    const frame = Sel.frameInView(s.base, s.m, Sel.IDENTITY);
    const x = Math.min(...frame.map((p) => p.x));
    const y = Math.min(...frame.map((p) => p.y));
    const height = Math.max(...frame.map((p) => p.y)) - y;
    const before = new Set(s.parts[0].ids);
    this.nudgeSelection(
      this.opts.project.canvasWidth + 32 - x,
      Math.max(0, (this.opts.project.canvasHeight - height) / 2) - y,
    );
    const moved = await this.commitSelection();
    if (!canCommit() || !moved || ![...moved.values()].flat().some((id) => !before.has(id))) return;
    const paint = [...store.layers()]
      .reverse()
      .find((l) => l.kind !== "image" && l.visible && !l.locked);
    if (paint) {
      this.setTool("brush");
      this.setActiveLayer(paint.id);
    }
    this.fit();
    this.set({
      toolNotice:
        "Reference beside the canvas. You can lower its Layer opacity for tracing, or draw on a separate paint layer.",
    });
  }

  private imagePicker: (() => void) | null = null;

  /** The page's file picker for pictures (opened by "Add an image" anywhere). */
  setImagePicker(open: (() => void) | null) {
    this.imagePicker = open;
  }

  /** Opens the file picker to add a picture. */
  pickImage() {
    if (!this.state.readOnly) this.imagePicker?.();
  }

  /**
   * Adds a picture as a new image layer above the current one (one undo step), then picks
   * it up so it can be placed. Problems are shown as a tool notice.
   */
  async importImage(file: Blob & { name?: string }) {
    const engine = this.engine;
    const store = this.store;
    const meta = store?.meta;
    const canCommit = this.captureEdit();
    if (!engine || !store || !meta || !canCommit || this.state.importing) return;
    if (this.state.layers.length >= this.state.layerLimit) {
      this.set({
        toolNotice: `This canvas owner's plan allows ${this.state.layerLimit} layers. Existing layers are kept.`,
      });
      return;
    }
    if (this.session) await this.commitSelection();
    if (!canCommit()) return;
    this.set({ importing: true, toolNotice: null });
    try {
      const img = await prepareImage(file);
      if (!canCommit()) return;
      const m = placement(img.w, img.h, meta.width, meta.height);
      const blobs = await Promise.all(img.pieces.map((p) => engine.prepareBlob(p.bytes, "patch")));
      if (!canCommit()) return;
      // Other edits or a plan refresh may have filled the allowance while decoding.
      if (store.layers().length >= this.state.layerLimit) {
        this.set({
          toolNotice: `This canvas owner's plan allows ${this.state.layerLimit} layers. Existing layers are kept.`,
        });
        return;
      }
      const bottomUp = store.layers();
      const at = bottomUp.findIndex((l) => l.id === this.state.activeLayerId);
      const now = Date.now();
      let layerId: string | null = null;
      const ids: string[] = [];
      store.transact("local", (tx) => {
        layerId = tx.addLayer(
          { name: img.name, createdBy: this.opts.userId, kind: "image" },
          at < 0 ? bottomUp.length : at + 1,
        );
        img.pieces.forEach((p, i) => {
          const { hash, ref } = blobs[i];
          tx.putBlobRef(hash, ref);
          const id = engine.newId();
          ids.push(id);
          tx.addOp(layerId!, {
            v: 1,
            id,
            by: this.opts.userId,
            t: now,
            k: "raster",
            place: { patch: hash, at: p.at, m },
            bbox: engine.transformedBBox(m, p.at[0], p.at[1], ref.w, ref.h),
          });
        });
      });
      if (!layerId) return;
      this.noteCommit();
      this.setActiveLayer(layerId);
      this.refreshDoc();
      this.setTool("select");
      this.beginSelection(new Map([[layerId, ids]]));
    } catch (err) {
      if (!canCommit()) return;
      if (!(err instanceof ImageImportError)) console.error("image import failed", err);
      this.set({
        toolNotice:
          err instanceof ImageImportError
            ? err.message
            : "Couldn't add that image. It may be too big to share; try a smaller one.",
      });
    } finally {
      if (this.store === store) this.set({ importing: false });
    }
  }

  /* --------------------------------------------------------------- lasso */

  private lastShape: { layerId: string; id: string; gen: number } | null = null;
  private shapeDrag: {
    pointerId: number;
    layerId: string;
    from: { x: number; y: number };
    pts: number[] | null;
    canCommit: () => boolean;
  } | null = null;

  setShape(settings: Partial<Pick<StudioState, "shapeKind" | "shapeFilled" | "shapeWidth">>) {
    this.cancelShape();
    this.set({
      ...settings,
      ...(settings.shapeWidth !== undefined
        ? {
            shapeWidth: Number.isFinite(settings.shapeWidth)
              ? Math.max(0.25, Math.min(100, settings.shapeWidth))
              : this.state.shapeWidth,
          }
        : {}),
    });
  }

  private beginShape(e: PointerEvent) {
    if (
      e.button !== 0 ||
      this.shapeDrag ||
      this.state.blocked ||
      this.gesture ||
      this.state.spacePan
    )
      return;
    if (e.pointerType === "touch" && (this.penSeen || this.touches.size > 1)) return;
    const canCommit = this.captureEdit();
    const layerId = this.state.activeLayerId;
    if (!canCommit || !layerId || !this.engine || !this.renderer) return;
    // Leave the width field before drawing, so V/Escape act on the canvas again.
    this.canvas?.focus?.({ preventScroll: true });
    this.shapeDrag = {
      pointerId: e.pointerId,
      layerId,
      canCommit,
      from: this.engine.viewToCanvas(this.renderer.camera, this.local(e)),
      pts: null,
    };
    try {
      this.canvas?.setPointerCapture(e.pointerId);
    } catch {
      /* synthetic pointer */
    }
    e.preventDefault();
  }

  private moveShape(e: PointerEvent) {
    const drag = this.shapeDrag;
    if (!drag || !this.engine || !this.renderer) return;
    drag.pts = this.engine.shapeContour(
      this.state.shapeKind,
      drag.from,
      this.engine.viewToCanvas(this.renderer.camera, this.local(e)),
      this.state.shapeWidth,
      this.state.shapeFilled,
      e.shiftKey,
    );
    if (this.overlayRaf) return;
    this.overlayRaf = requestAnimationFrame(() => {
      this.overlayRaf = 0;
      const c = this.overlay;
      const m = this.viewMatrix();
      if (!c || !m) return;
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
      const pts = this.shapeDrag?.pts;
      if (!pts) return;
      ctx.save();
      ctx.setTransform(m[0] * dpr, m[1] * dpr, m[2] * dpr, m[3] * dpr, m[4] * dpr, m[5] * dpr);
      ctx.beginPath();
      for (let i = 0; i < pts.length; i += 2) {
        if (i === 0) ctx.moveTo(pts[i] / 8, pts[i + 1] / 8);
        else ctx.lineTo(pts[i] / 8, pts[i + 1] / 8);
      }
      ctx.closePath();
      ctx.globalAlpha = this.state.opacity;
      ctx.fillStyle = `#${this.state.color.toString(16).padStart(6, "0")}`;
      ctx.fill("nonzero");
      ctx.restore();
    });
  }

  private cancelShape() {
    if (!this.shapeDrag) return;
    this.shapeDrag = null;
    this.clearOverlay();
  }

  private endShape(commit: boolean) {
    const drag = this.shapeDrag;
    this.cancelShape();
    if (!commit || !drag?.pts || !drag.canCommit() || !this.engine) return;
    if (this.state.activeLayerId !== drag.layerId || this.blockReason(drag.layerId)) return;
    const op = this.engine.geometricShapeOp(
      drag.pts,
      this.state.color,
      this.opts.userId,
      this.state.opacity,
    );
    this.tx((tx) => tx.addOp(drag.layerId, op));
    if (!this.store?.ops(drag.layerId).some((record) => record.id === op.id)) return;
    this.lastShape = { layerId: drag.layerId, id: op.id, gen: this.gen };
    this.noteCommit();
    this.rememberColor();
    this.refreshDoc();
    // Keep drawing without another tool switch. V / Select picks the most recent shape.
  }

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
    const ctx = c?.getContext("2d");
    if (c && ctx) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, c.width, c.height);
    }
    if (this.session || this.settling) this.drawSelectionOverlay();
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
    if (
      !Number.isFinite(at.x) ||
      !Number.isFinite(at.y) ||
      (to && (!Number.isFinite(to.x) || !Number.isFinite(to.y)))
    )
      return false;
    const r = this.renderer;
    const engine = this.engine;
    const layerId = this.state.activeLayerId;
    const store = this.store;
    const canCommit = this.captureEdit();
    if (!r || !engine || !store || !canCommit || this.state.filling) return false;
    if (!layerId || this.blockReason(layerId)) return false;
    const W = this.opts.project.canvasWidth;
    const H = this.opts.project.canvasHeight;
    if (at.x < 0 || at.y < 0 || at.x >= W || at.y >= H) return false;
    this.set({ filling: true, toolNotice: null });
    try {
      await r.whenIdle();
      if (!canCommit()) return false;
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
        // Brave adds a little noise to read-back pixels: "exact" allows that much.
        Math.max(this.state.fill.tolerance, readbackNoise()),
        this.state.fill.gap * k,
        true,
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
      if (
        !canCommit() ||
        !pieces.length ||
        this.state.activeLayerId !== layerId ||
        this.blockReason(layerId)
      )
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
      if (!canCommit()) return false;
      this.set({
        toolNotice:
          err instanceof Error &&
          (err.name === "FillTooDetailedError" || err.name === "OpenFillAreaError")
            ? err.message
            : "That area couldn't be filled. Try again.",
      });
      if (!(
        err instanceof Error &&
        (err.name === "FillTooDetailedError" || err.name === "OpenFillAreaError")
      ))
        console.error("fill failed", err);
      return false;
    } finally {
      if (this.store === store) this.set({ filling: false });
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
      /** Predicted ink shown in the last frame (view px), or null; and frames that showed one. */
      inkAhead: () => (this.lastTail ? structuredClone(this.lastTail) : null),
      inkAheadFrames: () => this.tailFrames,
      /** Painted pixels left on the predicted-ink canvas (0 once the stroke ends). */
      inkAheadPixels: () => {
        const c = this.inkAhead;
        const ctx = c?.getContext("2d");
        if (!c || !ctx || !c.width || !c.height) return 0;
        const d = ctx.getImageData(0, 0, c.width, c.height).data;
        let n = 0;
        for (let i = 3; i < d.length; i += 4) if (d[i]) n++;
        return n;
      },
      counts: () => ({
        ...this.strokeCounts,
        reasons: { ...this.strokeCounts.reasons },
        recovered: { ...this.strokeCounts.recovered },
      }),
      opCount: () =>
        (this.store?.layers() ?? []).reduce((n, l) => n + (this.store?.ops(l.id).length ?? 0), 0),
      /** Layers top first: name and how many ops each holds. */
      layerOps: () =>
        (this.store?.layers() ?? [])
          .slice()
          .reverse()
          .map((l) => ({ name: l.name, ops: this.store?.ops(l.id).length ?? 0 })),
      /**
       * The most recent stroke (by op time): how many samples it was stored with, and how far
       * its points stray from the straight line between its ends (canvas px).
       */
      lastStroke: () => {
        const engine = this.engine;
        const store = this.store;
        if (!engine || !store) return null;
        let last: Engine.StrokeOp | null = null;
        for (const l of store.layers())
          for (const o of store.ops(l.id))
            if (
              (o as Engine.StrokeOp).k === "stroke" &&
              (!last || (o as Engine.StrokeOp).t >= last.t)
            )
              last = o as Engine.StrokeOp;
        if (!last) return null;
        const d = engine.decodeSamples(last.samples);
        const [x0, y0, x1, y1] = [d.x[0], d.y[0], d.x[d.n - 1], d.y[d.n - 1]];
        const len = Math.hypot(x1 - x0, y1 - y0) || 1;
        let stray = 0;
        for (let i = 0; i < d.n; i++)
          stray = Math.max(
            stray,
            Math.abs((d.x[i] - x0) * (y1 - y0) - (d.y[i] - y0) * (x1 - x0)) / len,
          );
        return { samples: d.n, stray };
      },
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
      /** Exact artwork RGBA for checkpoint regression tests. Unlike a DOM screenshot,
       * this excludes floating controls, dialogs, cursor and loading animations. */
      artworkPixels: async () => {
        const renderer = this.renderer,
          meta = this.store?.meta;
        if (!renderer || !meta) return null;
        await renderer.whenIdle();
        const frame = renderer.snapshot(Math.max(meta.width, meta.height));
        if (!frame) return null;
        let binary = "";
        for (let i = 0; i < frame.data.length; i += 8192)
          binary += String.fromCharCode(...frame.data.subarray(i, i + 8192));
        return { w: frame.w, h: frame.h, rgba: btoa(binary) };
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
      /** The selection's handles (client px), or [] when nothing is selected. */
      selectionHandles: () => {
        const s = this.session;
        const view = this.viewAffine();
        if (!s || !view || !this.canvas) return [];
        const b = this.canvas.getBoundingClientRect();
        return Sel.handlesInView(s.base, s.m, view).map((h) => ({
          id: h.id,
          x: h.x + b.left,
          y: h.y + b.top,
        }));
      },
      /** Each selected layer's preview area (canvas px), or null while it's being drawn. */
      selectionPreview: () =>
        this.session?.parts.map((p) =>
          p.preview
            ? {
                x: p.preview.x,
                y: p.preview.y,
                w: p.preview.canvas.width,
                h: p.preview.canvas.height,
              }
            : null,
        ) ?? [],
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

  /** Throttle busy frames, but always publish transitions: an idle renderer stops emitting. */
  private onPerfFrame(stats: Engine.RendererStats, gpu: string) {
    const now = performance.now();
    const w = this.perfWindow;
    if (!w.t) w.t = now;
    w.frames++;
    const elapsed = now - w.t;
    const periodic = elapsed >= 250;
    if (periodic) {
      w.fps = (w.frames * 1000) / elapsed;
      w.t = now;
      w.frames = 0;
    }
    if (!periodic && this.perfSample?.stats.idle === stats.idle) return;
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
    pro?: boolean;
    transparent?: boolean;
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
      exportScale(
        this.store?.meta?.width ?? this.opts.project.canvasWidth,
        this.store?.meta?.height ?? this.opts.project.canvasHeight,
        opts.scale,
        opts.pro === true,
      ),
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
    if (info.transparent && (opts.format === "jpeg" || !opts.pro || opts.transparent === false)) {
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
    const made = out;
    try {
      const blob = await new Promise<Blob | null>((res) => file.toBlob(res, type, quality));
      if (!blob) throw new Error("This browser couldn't save the image. Try PNG.");
      if (blob.type !== type)
        throw new Error(`This browser can't save ${opts.format.toUpperCase()}. Try PNG.`);
      return { blob, width: info.width, height: info.height, limited: info.limited };
    } finally {
      // iPhone and iPad keep big canvases' memory until it's given back (browser-quirks.ts).
      releaseCanvas(file);
      releaseCanvas(made);
    }
  }

  /** Renders the artwork at ≤ 512 px and uploads it (WebP, PNG fallback). */
  private async uploadThumbnail() {
    if (!this.opts.onThumbnail || this.state.readOnly) return;
    const snap = this.renderer?.snapshot(512);
    if (!snap) return;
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
    releaseCanvas(c);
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

const SCOPE_KEY = "dt-select-scope-v1";

function loadSelectScope(): "all" | "layer" {
  try {
    if (typeof localStorage === "undefined") return "all";
    return localStorage.getItem(SCOPE_KEY) === "layer" ? "layer" : "all";
  } catch {
    return "all";
  }
}

function saveSelectScope(v: "all" | "layer") {
  try {
    localStorage.setItem(SCOPE_KEY, v);
  } catch {
    /* private mode */
  }
}

const SMOOTH_KEY = "dt-smoothing-v1";
/** Line smoothing until someone changes it: noticeably cleaner lines, little lag. */
export const DEFAULT_SMOOTHING = 0.4;

function loadSmoothing(): number {
  try {
    if (typeof localStorage === "undefined") return DEFAULT_SMOOTHING;
    const v = Number(localStorage.getItem(SMOOTH_KEY) ?? "NaN");
    return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : DEFAULT_SMOOTHING;
  } catch {
    return DEFAULT_SMOOTHING;
  }
}

function saveSmoothing(v: number) {
  try {
    localStorage.setItem(SMOOTH_KEY, String(v));
  } catch {
    /* private mode */
  }
}

const ERASE_ALL_KEY = "dt-erase-all-v1";

function loadEraseAll(): boolean {
  try {
    return typeof localStorage !== "undefined" && localStorage.getItem(ERASE_ALL_KEY) === "1";
  } catch {
    return false;
  }
}

function saveFlag(key: string, on: boolean) {
  try {
    localStorage.setItem(key, on ? "1" : "0");
  } catch {
    /* private mode */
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
