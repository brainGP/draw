import {
  isPixelAligned,
  IDENTITY_CAMERA,
  cameraMatrix,
  viewToCanvas,
  visibleCanvasRect,
  type Camera,
} from "../camera/camera";
import type { ViewportSize } from "../camera/viewport";
import { ENGINE_CONTEXT_ATTRIBUTES } from "../caps/gpu";
import {
  brushSupported,
  DAB_STRIDE,
  dabTouchesTile,
  DabList,
  DAB_MARGIN,
  generateDabs,
} from "../brush/dabs";
import type { BrushParams } from "../brush/params";
import type { BlobStore } from "../doc/blobs";
import type { YDocStore } from "../doc/store";
import type { BlendMode as DocBlendMode, DocMeta } from "../doc/types";
import { createProgram } from "./gl";
import type { DecodedImage } from "../raster/png";
import { PatchCache } from "./patches";
import { CHECKER, checkerCell } from "./reference";
import { exportSize, exportTilePlan } from "./export";
import * as S from "./shaders/index.generated";
import { concatSamples } from "../stroke/samples";
import { decodeSamples } from "../stroke/smp1";
import { polygonPatch } from "./polygon";
import { planLayer, type LayerPlan, type RenderSource, type StrokeSource } from "./sources";
import { placedPatch } from "./placed";
import { GLState, type BlendMode } from "./state";
import {
  ATLAS_LEVELS,
  eachTile,
  tierTileBudget,
  tileKey,
  TILE_SIZE,
  TILES_PER_PAGE,
  tilesInRect,
  intersectRect,
  previewArea,
  tilesCovering,
  TileResidency,
  type TileRange,
} from "./tiles";

/**
 * Renderer core (Engine §4.6, Perf §8.3): GL state cache, atlas pages, tile cache, compositor
 * with below/above caches, camera + HiDPI, background, and context-loss recovery.
 *
 * - The GPU holds only caches. Every tile is rebuilt from the document (its op records and
 *   blobs), so a lost context or an evicted tile never loses data (Engine §4.11).
 * - Frames are drawn only when something changed (dirty-only rendering).
 * - While a layer is "active", a frame is: BELOW cache (background + layers under it), the
 *   active layer's tiles, ABOVE cache (layers over it). The caches are viewport-sized and are
 *   rebuilt only when the camera, the layer stack or a non-active layer's content changes.
 * - Strokes (M3, Engine §4.5–4.6): dabs accumulate in a 256²-tiled stroke buffer (RGBA16F
 *   when the GPU can render to it, else RGBA8 + Bayer dither) and are merged into layer tiles
 *   at the brush opacity. A tile rebuild replays each stroke the same way into a scratch
 *   stroke tile; the live stroke draws its dabs into the same kind of tiles as they arrive and
 *   merges them on commit with the same shader, so live ≡ replay.
 * - Runs wherever a WebGL2 context exists (main thread now, a worker host in M6): no DOM use
 *   beyond the canvas element's context events.
 */

export type RendererStatus = "ready" | "restoring" | "unsupported";

export type RendererOptions = {
  store: YDocStore;
  blobs: BlobStore | null;
  /**
   * Decodes blobs the engine's own PNG decoder can't (WebP: imported pictures), to straight
   * RGBA. The web app passes one built on createImageBitmap.
   */
  decodeImage?: (bytes: Uint8Array, mime: string) => Promise<DecodedImage>;
  /** Max resident tiles (GPU budget). Default: tier T3, the conservative budget (Perf §8.2). */
  tileBudget?: number;
  /** Max ms of tile rasterization per frame (Perf §8.3 chunked replay). */
  rasterBudgetMs?: number;
  /** Premultiplied RGBA (0–1) outside the artboard. Default transparent. */
  pasteboard?: [number, number, number, number];
  onStatus?: (s: RendererStatus) => void;
  /** Called after each drawn frame (perf HUD, tests). */
  onFrame?: (s: RendererStats) => void;
  contextAttributes?: WebGLContextAttributes;
  /** Use the RGBA8 + dither stroke buffer even when half float is renderable (tests). */
  forceRgba8StrokeBuffer?: boolean;
};

export type RendererStats = {
  status: RendererStatus;
  frames: number;
  lastFrameMs: number;
  drawCalls: number;
  tilesResident: number;
  tileBudget: number;
  atlasPages: number;
  tilesRasterized: number;
  /** Layer tiles updated by drawing someone else's new stroke on top (no rebuild). */
  tilesAppended: number;
  /** Tiles with something on them that a frame couldn't draw yet (summed over frames). An
   * edit to a canvas that's already on screen should add none (see `stale`). */
  holes: number;
  evictions: number;
  mipsBuilt: number;
  cacheRebuilds: number;
  contextRestores: number;
  patchDecodes: number;
  patchesLoading: number;
  /** Known ops not drawn yet because their renderer lands in a later milestone, by kind. */
  pendingOps: Record<string, number>;
  unknownOps: number;
  invalidOps: number;
  /** Tile builds that skipped a patch whose bytes are missing or undecodable. */
  missingBlobs: number;
  /** Stroke ops whose samples failed to decode (skipped, never altered). */
  badStrokes: number;
  /** Stroke-buffer format: "rgba16f", or "rgba8" (+ dither) when half float isn't renderable. */
  strokeFormat: "rgba16f" | "rgba8" | null;
  /** Stroke-buffer tiles held by the live stroke. */
  liveStrokeTiles: number;
  dabsDrawn: number;
  idle: boolean;
  glState: { calls: number; skipped: number };
};

type CacheBuild = { layer: number; drawn: Set<string> };

type LayerState = {
  id: string;
  reference: boolean;
  exterior: boolean;
  visible: boolean;
  opacity: number;
  blend: DocBlendMode;
  plan: LayerPlan;
  /** tileKey → sources intersecting that tile, in op order. Tiles not listed are empty. */
  tileSources: Map<string, RenderSource[]>;
};

type Programs = {
  reference: { p: WebGLProgram; u: Record<string, WebGLUniformLocation | null> };
  tile: { p: WebGLProgram; u: Record<string, WebGLUniformLocation | null> };
  blit: { p: WebGLProgram; u: Record<string, WebGLUniformLocation | null> };
  bg: { p: WebGLProgram; u: Record<string, WebGLUniformLocation | null> };
  patch: { p: WebGLProgram; u: Record<string, WebGLUniformLocation | null> };
  down: { p: WebGLProgram; u: Record<string, WebGLUniformLocation | null> };
  dab: { p: WebGLProgram; u: Record<string, WebGLUniformLocation | null> };
  merge: { p: WebGLProgram; u: Record<string, WebGLUniformLocation | null> };
};

type StrokeSlot = { page: number; index: number };

/** The stroke being drawn (Engine §4.3): its dabs grow; tiles are drawn at frame time. */
type LiveStroke = {
  layerId: string;
  brush: BrushParams;
  color: number;
  color2: number;
  dabs: DabList;
  /** Dabs already drawn into stroke tiles. */
  drawn: number;
  tiles: Map<string, StrokeSlot>;
};

type GpuRes = {
  prog: Programs;
  emptyVao: WebGLVertexArrayObject;
  tileVao: WebGLVertexArrayObject;
  instanceBuf: WebGLBuffer;
  pages: WebGLTexture[];
  tileFbo: WebGLFramebuffer;
  staging: WebGLTexture;
  scratch: WebGLTexture;
  scratchFbo: WebGLFramebuffer;
  samplerLinear: WebGLSampler;
  samplerNearest: WebGLSampler;
  dabVao: WebGLVertexArrayObject;
  dabBuf: WebGLBuffer;
  strokeFormat: "rgba16f" | "rgba8";
  /** Replay scratch stroke tile (1 slice) and the live stroke-buffer pages (64 slices each). */
  replayStroke: WebGLTexture;
  strokePages: WebGLTexture[];
  strokeFbo: WebGLFramebuffer;
  below: { tex: WebGLTexture; fbo: WebGLFramebuffer } | null;
  above: { tex: WebGLTexture; fbo: WebGLFramebuffer } | null;
  /** The active layer, isolated while a stroke is live (eraser preview, exact opacity). */
  active: { tex: WebGLTexture; fbo: WebGLFramebuffer } | null;
  references: { tex: WebGLTexture; fbo: WebGLFramebuffer } | null;
  cacheSize: [number, number];
};

const MAX_INSTANCES = 4096;
/** Dabs per instanced draw (Engine §4.5). */
const MAX_DABS = 8192;
/** Decoded dabs kept for tile rebuilds (≈ 32 B each). */
const DAB_CACHE_LIMIT = 1_000_000;
const lkey = (layerId: string, tk: string) => `${layerId}|${tk}`;
/** Layer blend modes the renderer implements; others draw as "normal" (counted in stats). */
export const SUPPORTED_LAYER_BLENDS: readonly DocBlendMode[] = [
  "normal",
  "multiply",
  "screen",
  "add",
];
const layerBlend = (b: DocBlendMode): BlendMode =>
  b === "multiply" ? "multiply" : b === "screen" ? "screen" : b === "add" ? "add" : "over";
const rgb = (c: number): [number, number, number] => [
  ((c >> 16) & 255) / 255,
  ((c >> 8) & 255) / 255,
  (c & 255) / 255,
];

type Canvas = HTMLCanvasElement | OffscreenCanvas;

/** Key prefix for a tile rebuilt in a spare slot, waiting to replace its stale self. */
const FRESH = "\u0002";

export class Renderer {
  readonly gl: WebGL2RenderingContext;
  private readonly state: GLState;
  private res: GpuRes | null = null;
  private readonly residency: TileResidency;
  private readonly ready = new Set<string>(); // layer|tile keys whose slot holds current pixels
  private readonly mipsReady = new Set<string>();
  /**
   * Tiles an edit (undo, redo, a fill, someone else's change) made out of date whose slot
   * still holds the old pixels. On screen they keep showing the old pixels while their
   * rebuilt versions are made in spare slots (`fresh`); once every such tile in view is
   * rebuilt they all swap at once, so an edit never shows holes or a patchwork of old and new.
   */
  private readonly stale = new Set<string>();
  private readonly fresh = new Set<string>();
  private readonly patches: PatchCache;
  private layers: LayerState[] = [];
  private meta: DocMeta | null = null;
  private activeId: string | null = null;
  private cam: Camera = IDENTITY_CAMERA;
  /** True while exportTiles renders: transparent backgrounds stay transparent (no checkerboard). */
  private exporting = false;
  private size: ViewportSize = { cssW: 1, cssH: 1, deviceW: 1, deviceH: 1, dpr: 1, capped: false };
  private belowDirty = true;
  private aboveDirty = true;
  /**
   * Progress of a cache rebuild kept across frames: layers before `layer` are fully drawn
   * into the cache, and `drawn` holds the tiles of `layer` already drawn. A rebuild that
   * runs out of time or GPU tile budget resumes here instead of starting over, so the tile
   * budget only has to hold one layer's visible tiles (fixes the M2 zoomed-out livelock).
   */
  private belowBuild: CacheBuild | null = null;
  private aboveBuild: CacheBuild | null = null;
  /** The above cache was skipped (direct drawing) and no longer matches the document. */
  private aboveStale = false;

  /** Marks both viewport caches for a rebuild from scratch. */
  private referenceDirty = true;
  private referenceBuild: CacheBuild | null = null;

  private dirtyCaches(references = true) {
    this.belowDirty = this.aboveDirty = true;
    this.belowBuild = this.aboveBuild = null;
    if (references) {
      this.referenceDirty = true;
      this.referenceBuild = null;
    }
  }
  private lost = false;
  private _status: RendererStatus = "ready";
  private scheduled: number | null = null;
  private waiters: (() => void)[] = [];
  private destroyed = false;
  private readonly unsub: (() => void)[] = [];
  private rasterBudgetMs: number;
  private readonly pasteboard: [number, number, number, number];
  private frameNo = 0;
  private needsMore = false;
  private stats_ = {
    lastFrameMs: 0,
    drawCalls: 0,
    tilesRasterized: 0,
    tilesAppended: 0,
    holes: 0,
    mipsBuilt: 0,
    cacheRebuilds: 0,
    contextRestores: 0,
    missingBlobs: 0,
    badStrokes: 0,
    dabsDrawn: 0,
  };
  private live: LiveStroke | null = null;
  /** Set by commitLiveStroke: the ops about to be appended and the tiles already merged. */
  private expect: { layerId: string; opIds: Set<string>; merged: Set<string> } | null = null;
  private readonly dabCache = new Map<string, DabList | null>();
  private dabCacheSize = 0;
  private readonly dabScratch = new Float32Array(MAX_DABS * DAB_STRIDE);

  constructor(
    private readonly canvas: Canvas,
    private readonly opts: RendererOptions,
  ) {
    const gl = canvas.getContext(
      "webgl2",
      opts.contextAttributes ?? ENGINE_CONTEXT_ATTRIBUTES,
    ) as WebGL2RenderingContext | null;
    if (!gl) throw new Error("WebGL2 is not available");
    this.gl = gl;
    this.state = new GLState(gl);
    this.residency = new TileResidency(opts.tileBudget ?? tierTileBudget("T3"));
    this.rasterBudgetMs = opts.rasterBudgetMs ?? 6;
    this.pasteboard = opts.pasteboard ?? [0, 0, 0, 0];
    this.patches = new PatchCache(
      opts.blobs,
      (h) => opts.store.blobRef(h),
      () => this.onPatchLoaded(),
      undefined,
      opts.decodeImage,
    );
    canvas.addEventListener("webglcontextlost", this.onLost as EventListener);
    canvas.addEventListener("webglcontextrestored", this.onRestored as EventListener);
    this.initGpu();
    this.syncFromStore();
    const s = opts.store;
    this.unsub.push(
      s.on("metaChanged", () => this.syncFromStore()),
      s.on("layersChanged", () => this.syncFromStore()),
      s.on("opsChanged", (e) => e.type === "opsChanged" && this.invalidateLayer(e.layerId)),
    );
  }

  /* ------------------------------------------------------------ public API */

  get status() {
    return this._status;
  }

  get camera(): Camera {
    return this.cam;
  }

  get viewport(): ViewportSize {
    return this.size;
  }

  setCamera(c: Camera) {
    this.cam = c;
    this.dirtyCaches();
    this.requestFrame();
  }

  /** Sets the drawing-buffer size (from observeViewport). */
  resize(size: ViewportSize) {
    this.size = size;
    if (this.canvas.width !== size.deviceW) this.canvas.width = size.deviceW;
    if (this.canvas.height !== size.deviceH) this.canvas.height = size.deviceH;
    this.dirtyCaches();
    this.requestFrame();
  }

  /** The layer drawn live between the caches (the layer being painted on). */
  setActiveLayer(id: string | null) {
    if (id === this.activeId) return;
    this.activeId = id;
    this.dirtyCaches();
    this.requestFrame();
  }

  get activeLayer() {
    return this.activeId;
  }

  requestFrame() {
    if (this.destroyed || this.scheduled !== null) return;
    const raf =
      typeof requestAnimationFrame === "function"
        ? requestAnimationFrame
        : (cb: FrameRequestCallback) =>
            setTimeout(() => cb(performance.now()), 16) as unknown as number;
    this.scheduled = raf(() => {
      this.scheduled = null;
      this.frame(false);
    });
  }

  /** Resolves when nothing is pending: blobs decoded, caches complete, all visible tiles drawn. */
  whenIdle(): Promise<void> {
    if (this.isIdle()) return Promise.resolve();
    this.requestFrame();
    return new Promise((r) => this.waiters.push(r));
  }

  /**
   * Draws a complete frame now (no rasterization time budget) and reads it back: RGBA8,
   * premultiplied, top-left origin. Readback happens in the same task as drawing, so it works
   * with `preserveDrawingBuffer: false`. For tests, the eyedropper and thumbnails.
   */
  readPixels(): { w: number; h: number; data: Uint8Array } {
    this.dirtyCaches();
    this.frame(true);
    const gl = this.gl;
    const w = gl.drawingBufferWidth;
    const h = gl.drawingBufferHeight;
    const raw = new Uint8Array(w * h * 4);
    this.state.bindFramebuffer(null);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, raw);
    const out = new Uint8Array(raw.length);
    const row = w * 4;
    for (let y = 0; y < h; y++) out.set(raw.subarray((h - 1 - y) * row, (h - y) * row), y * row);
    return { w, h, data: out };
  }

  /**
   * Eyedropper: the composited color under a point in CSS px of the canvas element, as
   * 0xRRGGBB, or null outside the artwork. Samples what's visible (all visible layers and
   * the background), drawn completely for this call.
   */
  pickColor(cssX: number, cssY: number): number | null {
    if (!this.meta || !this.res || this.lost || this.gl.isContextLost()) return null;
    const p = viewToCanvas(this.cam, { x: cssX, y: cssY });
    if (p.x < 0 || p.y < 0 || p.x >= this.meta.width || p.y >= this.meta.height) return null;
    this.dirtyCaches();
    this.frame(true);
    const gl = this.gl;
    const dx = Math.min(gl.drawingBufferWidth - 1, Math.max(0, Math.floor(cssX * this.size.dpr)));
    const dy = Math.min(gl.drawingBufferHeight - 1, Math.max(0, Math.floor(cssY * this.size.dpr)));
    const px = new Uint8Array(4);
    this.state.bindFramebuffer(null);
    gl.readPixels(dx, gl.drawingBufferHeight - 1 - dy, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    return (px[0] << 16) | (px[1] << 8) | px[2];
  }

  /**
   * The whole artwork (background included) rendered at most `maxSide` px on its long side,
   * RGBA8 top-left origin, for thumbnails. Renders with a temporary camera inside this call
   * and restores the view before returning, so nothing flickers on screen.
   */
  snapshot(maxSide: number): { w: number; h: number; data: Uint8Array } | null {
    if (!this.meta || !this.res || this.lost || this.gl.isContextLost()) return null;
    const gl = this.gl;
    const { width, height } = this.meta;
    const bw = gl.drawingBufferWidth;
    const bh = gl.drawingBufferHeight;
    const scale = Math.min(bw / width, bh / height, maxSide / Math.max(width, height));
    const w = Math.max(1, Math.floor(width * scale));
    const h = Math.max(1, Math.floor(height * scale));
    const saved = this.cam;
    this.cam = { scale: scale / this.size.dpr, rotation: 0, flipX: false, tx: 0, ty: 0 };
    try {
      this.dirtyCaches();
      this.frame(true);
      const raw = new Uint8Array(w * h * 4);
      this.state.bindFramebuffer(null);
      gl.readPixels(0, bh - h, w, h, gl.RGBA, gl.UNSIGNED_BYTE, raw);
      const out = new Uint8Array(raw.length);
      const row = w * 4;
      for (let y = 0; y < h; y++) out.set(raw.subarray((h - 1 - y) * row, (h - y) * row), y * row);
      return { w, h, data: out };
    } finally {
      this.cam = saved;
      this.dirtyCaches();
      this.frame(true);
    }
  }

  /**
   * Full-quality export: renders the whole artwork at `scale` (1 = one image pixel per
   * canvas pixel) in pieces the size of the drawing buffer and hands each piece to `onTile`
   * (RGBA8, premultiplied, top-left origin; `x`/`y` place it in the image). All in this
   * call, with the view restored before returning, so nothing flickers on screen. A
   * transparent background is exported transparent (no checkerboard). Returns null when
   * the renderer can't draw (context lost, nothing loaded).
   */
  exportTiles(
    scale: number,
    onTile: (t: { x: number; y: number; w: number; h: number; data: Uint8Array }) => void,
    /** Called once, before the first piece, with the final image size. */
    onStart?: (size: { width: number; height: number; transparent: boolean }) => void,
  ): {
    width: number;
    height: number;
    scale: number;
    transparent: boolean;
    limited: boolean;
  } | null {
    if (!this.meta || !this.res || this.lost || this.gl.isContextLost()) return null;
    const gl = this.gl;
    const size = exportSize(this.meta.width, this.meta.height, scale);
    const bw = gl.drawingBufferWidth;
    const bh = gl.drawingBufferHeight;
    const plan = exportTilePlan(size.width, size.height, size.scale, bw, bh);
    const transparent = this.meta.background.transparent;
    onStart?.({ width: size.width, height: size.height, transparent });
    const saved = this.cam;
    const dpr = this.size.dpr;
    this.exporting = true;
    try {
      for (const t of plan) {
        this.cam = {
          scale: size.scale / dpr,
          rotation: 0,
          flipX: false,
          tx: (-t.canvasX * size.scale) / dpr,
          ty: (-t.canvasY * size.scale) / dpr,
        };
        this.dirtyCaches();
        this.frame(true);
        const raw = new Uint8Array(t.w * t.h * 4);
        this.state.bindFramebuffer(null);
        gl.readPixels(0, bh - t.h, t.w, t.h, gl.RGBA, gl.UNSIGNED_BYTE, raw);
        const out = new Uint8Array(raw.length);
        const row = t.w * 4;
        for (let y = 0; y < t.h; y++)
          out.set(raw.subarray((t.h - 1 - y) * row, (t.h - y) * row), y * row);
        onTile({ x: t.x, y: t.y, w: t.w, h: t.h, data: out });
      }
    } finally {
      this.exporting = false;
      this.cam = saved;
      this.dirtyCaches();
      this.frame(true);
    }
    return { ...size, transparent };
  }

  /* ------------------------------------------------------- live strokes */

  /**
   * Starts a live stroke on `layerId` (which becomes the active layer). `dabs` is owned by the
   * caller and only grows; call `liveDabsAdded` after appending. Dabs are drawn into stroke
   * tiles at frame time (frame-aligned), never in the input handler.
   */
  beginLiveStroke(
    layerId: string,
    brush: BrushParams,
    color: number,
    dabs: DabList,
    color2: number = color,
  ) {
    const sup = brushSupported(brush);
    if (!sup.ok) throw new Error(`brush not supported yet: ${sup.reason}`);
    this.cancelLiveStroke();
    this.setActiveLayer(layerId);
    this.live = { layerId, brush, color, color2, dabs, drawn: 0, tiles: new Map() };
  }

  liveDabsAdded() {
    if (this.live && this.live.dabs.n > this.live.drawn) this.requestFrame();
  }

  /** Discards the live stroke (pointercancel, tool change). Nothing reaches the document. */
  cancelLiveStroke() {
    if (!this.live) return;
    this.live = null;
    this.trimStrokePages();
    this.requestFrame();
  }

  /**
   * Merges the live stroke into the layer's tiles **before** its ops are appended to the
   * document, and records which tiles now hold it, so the append doesn't rebuild them. Call
   * immediately before the transaction that adds `opIds`; if that transaction fails, call
   * `invalidate(layerId)`.
   */
  commitLiveStroke(opIds: readonly string[]) {
    const live = this.live;
    if (!live) return;
    const merged = new Set<string>();
    const l = this.layers.find((x) => x.id === live.layerId);
    if (l && this.res && !this.lost && !this.gl.isContextLost() && this.meta) {
      this.drawLiveDabs(live);
      const pinned = new Set<string>();
      for (const [tk, slot] of live.tiles) {
        const key = lkey(l.id, tk);
        if (!this.ready.has(key)) {
          // A tile that held nothing yet can start from empty; others rebuild from the document.
          if (l.tileSources.has(tk)) continue;
          const alloc = this.residency.allocate(key, this.frameNo, pinned);
          if (!alloc) continue;
          if (alloc.evicted) this.onEvicted(alloc.evicted);
          this.bindTileTarget(alloc.slot.page, alloc.slot.index);
          this.state.clearColor(0, 0, 0, 0);
          this.gl.clear(this.gl.COLOR_BUFFER_BIT);
          this.ready.add(key);
        }
        const slot2 = this.residency.get(key)!;
        pinned.add(key);
        this.bindTileTarget(slot2.page, slot2.index);
        this.mergeStrokeTile(this.strokePage(slot.page), slot.index, live.brush);
        this.mipsReady.delete(key);
        merged.add(tk);
      }
    }
    this.expect = { layerId: live.layerId, opIds: new Set(opIds), merged };
    this.live = null;
    this.trimStrokePages();
    this.requestFrame();
  }

  /** Rebuilds every tile of a layer from the document. */
  invalidate(layerId: string) {
    this.expect = null;
    this.invalidateLayer(layerId);
  }

  private authorFilter: ((by: string) => boolean) | null = null;

  /**
   * Draws only the ops whose author passes `keep` (null: everyone's). Used to replay how a
   * canvas was made, one artist at a time. Rebuilds every layer.
   */
  setAuthorFilter(keep: ((by: string) => boolean) | null) {
    this.authorFilter = keep;
    this.expect = null;
    this.layers = this.layers.map((l) => {
      this.dropLayerTiles(l.id);
      return this.buildLayer(l.id, l.visible, l.opacity, l.blend);
    });
    this.dabCache.clear();
    this.dabCacheSize = 0;
    this.dirtyCaches();
    this.requestFrame();
  }

  /** Drops every tile of every layer; all are rebuilt from the document (tests, recovery). */
  rebuildAll() {
    for (const l of this.layers) this.dropLayerTiles(l.id);
    this.dabCache.clear();
    this.dabCacheSize = 0;
    this.dirtyCaches();
    this.requestFrame();
  }

  stats(): RendererStats {
    const pendingOps: Record<string, number> = {};
    let unknownOps = 0;
    let invalidOps = 0;
    for (const l of this.layers) {
      for (const [k, n] of Object.entries(l.plan.pending)) pendingOps[k] = (pendingOps[k] ?? 0) + n;
      unknownOps += l.plan.unknown;
      invalidOps += l.plan.invalid;
    }
    return {
      status: this._status,
      frames: this.frameNo,
      lastFrameMs: this.stats_.lastFrameMs,
      drawCalls: this.stats_.drawCalls,
      tilesResident: this.residency.size,
      tileBudget: this.residency.budget,
      atlasPages: this.res?.pages.length ?? 0,
      tilesRasterized: this.stats_.tilesRasterized,
      tilesAppended: this.stats_.tilesAppended,
      holes: this.stats_.holes,
      evictions: this.residency.evictions,
      mipsBuilt: this.stats_.mipsBuilt,
      cacheRebuilds: this.stats_.cacheRebuilds,
      contextRestores: this.stats_.contextRestores,
      patchDecodes: this.patches.decodes,
      patchesLoading: this.patches.loading,
      pendingOps,
      unknownOps,
      invalidOps,
      missingBlobs: this.stats_.missingBlobs,
      badStrokes: this.stats_.badStrokes,
      strokeFormat: this.res?.strokeFormat ?? null,
      liveStrokeTiles: this.live?.tiles.size ?? 0,
      dabsDrawn: this.stats_.dabsDrawn,
      idle: this.isIdle(),
      glState: { calls: this.state.calls, skipped: this.state.skipped },
    };
  }

  destroy() {
    this.destroyed = true;
    for (const u of this.unsub) u();
    this.canvas.removeEventListener("webglcontextlost", this.onLost as EventListener);
    this.canvas.removeEventListener("webglcontextrestored", this.onRestored as EventListener);
    if (this.scheduled !== null && typeof cancelAnimationFrame === "function")
      cancelAnimationFrame(this.scheduled);
    this.releaseGpu();
    for (const w of this.waiters.splice(0)) w();
  }

  /* ------------------------------------------------------- document sync */

  private syncFromStore() {
    const store = this.opts.store;
    const meta = store.meta;
    const metaChanged = JSON.stringify(meta) !== JSON.stringify(this.meta);
    this.meta = meta;
    const views = store.layers();
    const old = new Map(this.layers.map((l) => [l.id, l]));
    const next: LayerState[] = [];
    for (const v of views) {
      const prev = old.get(v.id);
      if (prev && !metaChanged && prev.reference === (v.kind === "image")) {
        prev.visible = v.visible;
        prev.opacity = v.opacity;
        prev.blend = v.blend;
        next.push(prev);
        old.delete(v.id);
      } else {
        if (prev) this.dropLayerTiles(prev.id);
        old.delete(v.id);
        next.push(this.buildLayer(v.id, v.visible, v.opacity, v.blend));
      }
    }
    for (const gone of old.keys()) this.dropLayerTiles(gone);
    this.layers = next;
    if (this.activeId && !next.some((l) => l.id === this.activeId)) this.activeId = null;
    this.dirtyCaches();
    this.requestFrame();
  }

  /** Decoded pixels of a patch blob, or null while it loads (asking starts the load). */
  patchImage(hash: string): DecodedImage | null {
    const st = this.patches.get(hash);
    return st.state === "ready" ? st.image : null;
  }

  /** Ops left out of each layer for now (a selection being moved draws on the overlay). */
  private hiddenOps = new Map<string, ReadonlySet<string>>();

  /**
   * Leaves the given ops of a layer out of the picture until called again with null (or an
   * empty set). Used while a selection is being moved: the overlay shows it instead.
   */
  setHiddenOps(layerId: string, opIds: Iterable<string> | null) {
    const next = opIds ? new Set(opIds) : null;
    if (!next?.size && !this.hiddenOps.has(layerId)) return;
    if (next?.size) this.hiddenOps.set(layerId, next);
    else this.hiddenOps.delete(layerId);
    this.invalidateLayer(layerId);
  }

  /**
   * Some ops of a layer rendered on their own, at canvas resolution, as premultiplied RGBA8
   * (top-left origin) covering their bounds, also past the canvas edges (within one canvas
   * size of it). For previews of a
   * selection being moved. Resolves null when the renderer can't draw or nothing shows.
   */
  async renderOps(
    layerId: string,
    opIds: ReadonlySet<string>,
    opts: { maxPixels?: number; timeoutMs?: number } = {},
  ): Promise<{ x: number; y: number; w: number; h: number; data: Uint8Array } | null> {
    if (!this.meta || !this.res || this.lost || this.gl.isContextLost()) return null;
    const store = this.opts.store;
    const ops = store.ops(layerId).filter((o) => typeof o.id === "string" && opIds.has(o.id));
    const plan = planLayer(
      ops,
      (h) => store.blobRef(h),
      (h) => store.brush(h),
    );
    if (!plan.sources.length) return null;
    // Past the canvas edges too: a selection moved partly (or wholly) off the artboard is
    // still shown on the pasteboard while it's being moved, and comes back whole.
    const area = previewArea(
      plan.sources,
      this.meta.width,
      this.meta.height,
      store.layer(layerId)?.kind !== "image",
    );
    if (!area) return null;
    const { x: x0, y: y0, w, h } = area;
    const x1 = x0 + w;
    const y1 = y0 + h;
    if (w * h > (opts.maxPixels ?? 16_777_216)) return null;
    const tileSources = new Map<string, { tx: number; ty: number; srcs: RenderSource[] }>();
    for (const src of plan.sources) {
      for (const [tx, ty] of eachTile(tilesCovering(intersectRect(src, area)))) {
        const k = tileKey(tx, ty);
        let e = tileSources.get(k);
        if (!e) tileSources.set(k, (e = { tx, ty, srcs: [] }));
        e.srcs.push(src);
      }
    }
    const out = new Uint8Array(w * h * 4);
    const buf = new Uint8Array(TILE_SIZE * TILE_SIZE * 4);
    const deadline = performance.now() + (opts.timeoutMs ?? 5000);
    const gl = this.gl;
    for (const { tx, ty, srcs } of tileSources.values()) {
      const key = lkey("\u0001ops", tileKey(tx, ty));
      let res = this.rasterize(key, tx, ty, srcs, new Set());
      while (res === "waiting" && performance.now() < deadline) {
        await new Promise((r) => setTimeout(r, 16));
        if (!this.res || this.lost || this.gl.isContextLost()) return null;
        res = this.rasterize(key, tx, ty, srcs, new Set());
      }
      if (res !== "ok") {
        this.ready.delete(key);
        if (this.residency.get(key)) this.residency.release(key);
        continue;
      }
      const slot = this.residency.get(key)!;
      this.bindTileTarget(slot.page, slot.index);
      gl.readPixels(0, 0, TILE_SIZE, TILE_SIZE, gl.RGBA, gl.UNSIGNED_BYTE, buf);
      this.residency.release(key);
      this.ready.delete(key);
      this.mipsReady.delete(key);
      const ox = tx * TILE_SIZE;
      const oy = ty * TILE_SIZE;
      const sx0 = Math.max(x0, ox);
      const sy0 = Math.max(y0, oy);
      const sx1 = Math.min(x1, ox + TILE_SIZE);
      const sy1 = Math.min(y1, oy + TILE_SIZE);
      for (let y = sy0; y < sy1; y++) {
        const from = ((y - oy) * TILE_SIZE + (sx0 - ox)) * 4;
        out.set(buf.subarray(from, from + (sx1 - sx0) * 4), ((y - y0) * w + (sx0 - x0)) * 4);
      }
    }
    this.requestFrame();
    return { x: x0, y: y0, w, h, data: out };
  }

  private buildLayer(
    id: string,
    visible: boolean,
    opacity: number,
    blend: DocBlendMode,
  ): LayerState {
    const store = this.opts.store;
    const keep = this.authorFilter;
    const hidden = this.hiddenOps.get(id);
    const all = hidden
      ? store.ops(id).filter((rec) => !(typeof rec.id === "string" && hidden.has(rec.id)))
      : store.ops(id);
    const plan = planLayer(
      keep ? all.filter((rec) => keep(typeof rec.by === "string" ? rec.by : "")) : all,
      (h) => store.blobRef(h),
      (h) => store.brush(h),
    );
    const tileSources = new Map<string, RenderSource[]>();
    const W = this.meta?.width ?? 0;
    const H = this.meta?.height ?? 0;
    for (const src of plan.sources) {
      for (const [tx, ty] of eachTile(tilesInRect(src, W, H))) {
        const k = tileKey(tx, ty);
        let list = tileSources.get(k);
        if (!list) tileSources.set(k, (list = []));
        list.push(src);
      }
    }
    const reference = this.opts.store.layer(id)?.kind === "image";
    const exterior =
      reference && plan.sources.some((s) => s.x < 0 || s.y < 0 || s.x + s.w > W || s.y + s.h > H);
    return { id, reference, exterior, visible, opacity, blend, plan, tileSources };
  }

  private invalidateLayer(id: string) {
    const i = this.layers.findIndex((l) => l.id === id);
    if (i < 0) return this.syncFromStore();
    const l = this.layers[i];
    const next = this.buildLayer(id, l.visible, l.opacity, l.blend);
    if (l.reference || next.reference) this.dirtyCaches();
    const ex = this.expect;
    this.expect = null;
    const live =
      ex && ex.layerId === id && this.isExpectedAppend(l.plan.opIds, next.plan.opIds, ex.opIds)
        ? ex
        : null;
    // Tiered invalidation (Engine §4.8): only tiles touched by sources that were added or
    // removed are rebuilt, so undo/redo of one stroke costs its own footprint, not the layer.
    // Every rebuilt tile replays all of its current sources, so order changes are safe too.
    const dirty = this.changedSources(l.plan.sources, next.plan.sources);
    // Someone else's stroke added on top (drawing together, undo/redo elsewhere): draw just
    // that stroke over the tiles that are already built, instead of replaying every stroke
    // under it. Tiles merge their sources one after another, so this is the same result.
    if (!live && dirty && this.mergeAppendedStrokes(id, l.plan, next.plan, dirty)) {
      this.layers[i] = next;
      if (id !== this.activeId) this.dirtyCaches(false);
      this.requestFrame();
      return;
    }
    if (dirty === null) {
      this.dropLayerTiles(id);
    } else {
      for (const src of dirty) {
        for (const [tx, ty] of eachTile(tilesInRect(src, this.meta!.width, this.meta!.height))) {
          const tk = tileKey(tx, ty);
          // A stroke merged live into this tile is already there (live ≡ replay).
          if (live && src.kind === "stroke" && live.opIds.has(src.opId) && live.merged.has(tk))
            continue;
          const key = lkey(id, tk);
          this.dropFresh(key);
          if (this.ready.has(key) && this.residency.get(key)) {
            // Keep showing the old pixels until the rebuilt tiles are ready (see `stale`).
            this.stale.add(key);
          } else if (!this.stale.has(key)) {
            if (this.residency.get(key)) this.residency.release(key);
            this.mipsReady.delete(key);
          }
          this.ready.delete(key);
        }
      }
    }
    this.layers[i] = next;
    if (id !== this.activeId) this.dirtyCaches(false);
    this.requestFrame();
  }

  /**
   * Sources present in only one of the two plans (by identity: op ids + content of the
   * first op), or null when too much changed for a partial rebuild to be worthwhile.
   */
  private changedSources(before: RenderSource[], after: RenderSource[]): RenderSource[] | null {
    const id = (s: RenderSource) =>
      s.kind === "stroke"
        ? `s:${s.opIds.join(",")}`
        : s.kind === "polygon"
          ? `g:${s.opId}`
          : s.kind === "placed"
            ? `q:${s.opId}`
            : `p:${s.opId}:${s.hash}`;
    const a = new Map(before.map((s) => [id(s), s]));
    const b = new Map(after.map((s) => [id(s), s]));
    const out: RenderSource[] = [];
    for (const [k, s] of a) if (!b.has(k)) out.push(s);
    for (const [k, s] of b) if (!a.has(k)) out.push(s);
    // Bulk changes (load, clear, migrations): a full rebuild is simpler and no slower.
    return out.length > 256 ? null : out;
  }

  /**
   * The fast path for strokes appended to a layer by someone else: when the change is only
   * new stroke sources at the very end of the layer's order (nothing removed, nothing
   * reordered), replays each new stroke onto the layer tiles that are already built, the
   * way `rasterize` would as the last step. Tiles not built yet are left to `rasterize`.
   * Returns false (nothing done) when the change isn't such an append.
   */
  private mergeAppendedStrokes(
    id: string,
    before: LayerState["plan"],
    after: LayerState["plan"],
    dirty: RenderSource[],
  ): boolean {
    if (!dirty.length || !this.res || !this.meta || this.lost || this.gl.isContextLost()) {
      return false;
    }
    if (after.opIds.length <= before.opIds.length) return false;
    for (let k = 0; k < before.opIds.length; k++) {
      if (before.opIds[k] !== after.opIds[k]) return false;
    }
    // The changed sources must be exactly the last sources of the new plan, all strokes.
    const tail = after.sources.slice(after.sources.length - dirty.length);
    if (tail.length !== dirty.length) return false;
    for (let k = 0; k < dirty.length; k++) {
      if (tail[k] !== dirty[k] || dirty[k].kind !== "stroke") return false;
    }
    const W = this.meta.width;
    const H = this.meta.height;
    for (const src of dirty as StrokeSource[]) {
      for (const [tx, ty] of eachTile(tilesInRect(src, W, H))) {
        const key = lkey(id, tileKey(tx, ty));
        this.dropFresh(key); // rebuilt before this stroke: rebuild again
        if (!this.ready.has(key)) continue;
        const slot = this.residency.get(key);
        if (!slot) {
          this.ready.delete(key);
          this.mipsReady.delete(key);
          continue;
        }
        this.replayStroke(src, tx, ty);
        this.bindTileTarget(slot.page, slot.index);
        this.mergeStrokeTile(this.res.replayStroke, 0, src.brush);
        this.mipsReady.delete(key);
        this.stats_.tilesAppended++;
      }
    }
    return true;
  }

  private isExpectedAppend(before: string[], after: string[], added: Set<string>) {
    if (after.length !== before.length + added.size) return false;
    for (let i = 0; i < before.length; i++) if (before[i] !== after[i]) return false;
    for (let i = before.length; i < after.length; i++) if (!added.has(after[i])) return false;
    return true;
  }

  private dropLayerTiles(id: string) {
    const prefix = `${id}|`;
    for (const k of [...this.residency.keys()]) {
      const base = k.startsWith(FRESH) ? k.slice(FRESH.length) : k;
      if (!base.startsWith(prefix)) continue;
      this.residency.release(k);
      this.ready.delete(k);
      this.mipsReady.delete(k);
      this.stale.delete(base);
      this.fresh.delete(base);
    }
  }

  /** A slot was taken for another tile: forget what it held. */
  private onEvicted(key: string) {
    this.ready.delete(key);
    this.mipsReady.delete(key);
    if (key.startsWith(FRESH)) this.fresh.delete(key.slice(FRESH.length));
    else this.stale.delete(key);
  }

  /** Throws away a rebuilt-in-waiting tile (what it was built from changed again). */
  private dropFresh(key: string) {
    if (!this.fresh.delete(key)) return;
    this.residency.release(FRESH + key);
    this.ready.delete(FRESH + key);
    this.mipsReady.delete(FRESH + key);
  }

  private onPatchLoaded() {
    // Tiles waiting on a patch were never marked ready, so the next frame builds them.
    this.dirtyCaches(false);
    this.requestFrame();
  }

  /* --------------------------------------------------------- GPU resources */

  private initGpu() {
    const gl = this.gl;
    this.state.reset();
    const program = (vert: string, frag: string, names: string[]) => {
      const p = createProgram(gl, vert, frag);
      const u: Record<string, WebGLUniformLocation | null> = {};
      for (const n of names) u[n] = gl.getUniformLocation(p, n);
      return { p, u };
    };
    const prog: Programs = {
      reference: program(S.referenceVert, S.referenceFrag, [
        "uView",
        "uPlace",
        "uRect",
        "uSize",
        "uPatch",
        "uCanvas",
        "uOpacity",
      ]),
      tile: program(S.tileVert, S.tileFrag, [
        "uView",
        "uCanvas",
        "uTile",
        "uAtlas",
        "uLod",
        "uOpacity",
      ]),
      blit: program(S.fullscreenVert, S.blitFrag, ["uSrc", "uOpacity"]),
      bg: program(S.backgroundVert, S.backgroundFrag, [
        "uView",
        "uCanvas",
        "uChecker",
        "uColor",
        "uLight",
        "uDark",
        "uCell",
        "uViewH",
      ]),
      patch: program(S.patchVert, S.patchFrag, ["uDst", "uTile", "uPatch"]),
      down: program(S.fullscreenVert, S.downsampleFrag, ["uSrc", "uLevel", "uSlice"]),
      dab: program(S.dabVert, S.dabFrag, [
        "uOrigin",
        "uTile",
        "uColor",
        "uColor2",
        "uDither",
        "uGrain",
      ]),
      merge: program(S.fullscreenVert, S.mergeFrag, ["uStroke", "uSlice", "uOpacity"]),
    };
    const emptyVao = gl.createVertexArray()!;
    const tileVao = gl.createVertexArray()!;
    const instanceBuf = gl.createBuffer()!;
    gl.bindVertexArray(tileVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, instanceBuf);
    gl.bufferData(gl.ARRAY_BUFFER, MAX_INSTANCES * 16, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 16, 0);
    gl.vertexAttribDivisor(0, 1);
    const dabVao = gl.createVertexArray()!;
    const dabBuf = gl.createBuffer()!;
    gl.bindVertexArray(dabVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, dabBuf);
    gl.bufferData(gl.ARRAY_BUFFER, MAX_DABS * DAB_STRIDE * 4, gl.DYNAMIC_DRAW);
    for (const loc of [0, 1]) {
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 4, gl.FLOAT, false, DAB_STRIDE * 4, loc * 16);
      gl.vertexAttribDivisor(loc, 1);
    }
    gl.bindVertexArray(null);

    // Stroke buffer format (Engine §4.5): half float when renderable, else RGBA8 + dither.
    const strokeFbo = gl.createFramebuffer()!;
    let strokeFormat: "rgba16f" | "rgba8" = "rgba8";
    let replayStroke: WebGLTexture | null = null;
    if (
      !this.opts.forceRgba8StrokeBuffer &&
      (gl.getExtension("EXT_color_buffer_float") || gl.getExtension("EXT_color_buffer_half_float"))
    ) {
      replayStroke = this.makeStrokeArray(gl.RGBA16F, 1);
      gl.bindFramebuffer(gl.FRAMEBUFFER, strokeFbo);
      gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, replayStroke, 0, 0);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE)
        strokeFormat = "rgba16f";
      else {
        gl.deleteTexture(replayStroke);
        replayStroke = null;
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
    replayStroke ??= this.makeStrokeArray(gl.RGBA8, 1);

    const tex2d = (w: number, h: number) => {
      const t = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, w, h);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.bindTexture(gl.TEXTURE_2D, null);
      return t;
    };
    const staging = tex2d(TILE_SIZE, TILE_SIZE);
    // Tile uploads use texelFetch; the reference view uses bilinear sampling of the same staging texture.
    gl.bindTexture(gl.TEXTURE_2D, staging);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.bindTexture(gl.TEXTURE_2D, null);
    const scratch = tex2d(TILE_SIZE / 2, TILE_SIZE / 2);
    const scratchFbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, scratchFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, scratch, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    const sampler = (min: number, mag: number) => {
      const s = gl.createSampler()!;
      gl.samplerParameteri(s, gl.TEXTURE_MIN_FILTER, min);
      gl.samplerParameteri(s, gl.TEXTURE_MAG_FILTER, mag);
      gl.samplerParameteri(s, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.samplerParameteri(s, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return s;
    };
    this.res = {
      prog,
      emptyVao,
      tileVao,
      instanceBuf,
      pages: [],
      tileFbo: gl.createFramebuffer()!,
      staging,
      scratch,
      scratchFbo,
      samplerLinear: sampler(gl.LINEAR_MIPMAP_LINEAR, gl.LINEAR),
      samplerNearest: sampler(gl.NEAREST, gl.NEAREST),
      dabVao,
      dabBuf,
      strokeFormat,
      replayStroke,
      strokePages: [],
      strokeFbo,
      below: null,
      above: null,
      active: null,
      references: null,
      cacheSize: [0, 0],
    };
    this.state.reset();
  }

  private makeStrokeArray(format: number, slices: number) {
    const gl = this.gl;
    const t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, t);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, format, TILE_SIZE, TILE_SIZE, slices);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, null);
    return t;
  }

  private strokePage(i: number): WebGLTexture {
    const r = this.res!;
    while (r.strokePages.length <= i) {
      const fmt = r.strokeFormat === "rgba16f" ? this.gl.RGBA16F : this.gl.RGBA8;
      r.strokePages.push(this.makeStrokeArray(fmt, TILES_PER_PAGE));
      this.state.reset(); // makeStrokeArray binds directly
    }
    return r.strokePages[i];
  }

  /** Keeps one stroke-buffer page between strokes; frees the rest (a page is 16–32 MiB). */
  private trimStrokePages() {
    const r = this.res;
    if (!r || this.live || this.gl.isContextLost()) return;
    for (const t of r.strokePages.splice(1)) {
      this.state.forgetTexture(t);
      this.gl.deleteTexture(t);
    }
  }

  /** Deletes GPU objects (no-op on a lost context, where they're already gone). */
  private releaseGpu() {
    const r = this.res;
    this.res = null;
    if (!r || this.gl.isContextLost()) return;
    const gl = this.gl;
    for (const t of [
      ...r.pages,
      ...r.strokePages,
      r.replayStroke,
      r.staging,
      r.scratch,
      r.below?.tex,
      r.above?.tex,
      r.active?.tex,
      r.references?.tex,
    ])
      if (t) gl.deleteTexture(t);
    gl.deleteVertexArray(r.dabVao);
    gl.deleteBuffer(r.dabBuf);
    for (const f of [
      r.tileFbo,
      r.scratchFbo,
      r.strokeFbo,
      r.below?.fbo,
      r.above?.fbo,
      r.active?.fbo,
      r.references?.fbo,
    ])
      if (f) gl.deleteFramebuffer(f);
    for (const p of Object.values(r.prog)) gl.deleteProgram(p.p);
    gl.deleteVertexArray(r.emptyVao);
    gl.deleteVertexArray(r.tileVao);
    gl.deleteBuffer(r.instanceBuf);
    gl.deleteSampler(r.samplerLinear);
    gl.deleteSampler(r.samplerNearest);
  }

  private page(i: number): WebGLTexture {
    const r = this.res!;
    while (r.pages.length <= i) {
      const gl = this.gl;
      const t = gl.createTexture()!;
      this.state.bindTexture(0, gl.TEXTURE_2D_ARRAY, t);
      gl.texStorage3D(
        gl.TEXTURE_2D_ARRAY,
        ATLAS_LEVELS,
        gl.RGBA8,
        TILE_SIZE,
        TILE_SIZE,
        TILES_PER_PAGE,
      );
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAX_LEVEL, ATLAS_LEVELS - 1);
      r.pages.push(t);
    }
    return r.pages[i];
  }

  private ensureCaches() {
    const r = this.res!;
    const { deviceW: w, deviceH: h } = this.size;
    const gl = this.gl;
    const make = () => {
      const tex = gl.createTexture()!;
      this.state.bindTexture(0, gl.TEXTURE_2D, tex);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, w, h);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      const fbo = gl.createFramebuffer()!;
      this.state.bindFramebuffer(fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      return { tex, fbo };
    };
    const release = (c: { tex: WebGLTexture; fbo: WebGLFramebuffer } | null) => {
      if (!c) return;
      this.state.forgetTexture(c.tex);
      gl.deleteTexture(c.tex);
      gl.deleteFramebuffer(c.fbo);
    };
    const needsReferences = this.layers.some(
      (l) => l.reference && l.exterior && l.visible && l.opacity > 0,
    );
    if (r.below && r.cacheSize[0] === w && r.cacheSize[1] === h) {
      if (needsReferences && !r.references) {
        r.references = make();
        this.dirtyCaches();
      }
      if (!needsReferences && r.references) {
        release(r.references);
        r.references = null;
        this.dirtyCaches();
      }
      return;
    }
    // Include active (previously leaked on every resize) and the optional reference cache.
    for (const c of [r.below, r.above, r.active, r.references]) release(c);
    r.below = make();
    r.above = make();
    r.active = make();
    r.references = needsReferences ? make() : null;
    r.cacheSize = [w, h];
    this.dirtyCaches();
  }

  /* --------------------------------------------------------- context loss */

  private onLost = (e: Event) => {
    e.preventDefault(); // allows webglcontextrestored to fire
    this.lost = true;
    this.res = null; // GL objects are gone with the context
    this.residency.clear();
    this.ready.clear();
    this.mipsReady.clear();
    this.stale.clear();
    this.fresh.clear();
    if (this.live) {
      this.live.tiles.clear();
      this.live.drawn = 0; // the live stroke's dabs are redrawn from the CPU list on restore
    }
    this.expect = null;
    this.setStatus("restoring");
  };

  private onRestored = () => {
    if (this.destroyed) return;
    this.lost = false;
    this.stats_.contextRestores++;
    this.initGpu();
    this.dirtyCaches();
    this.requestFrame(); // status returns to "ready" once a complete frame is drawn
  };

  private setStatus(s: RendererStatus) {
    if (this._status === s) return;
    this._status = s;
    this.opts.onStatus?.(s);
  }

  /* --------------------------------------------------------------- frames */

  /**
   * Time per frame for building tiles (ms). Raise it while the canvas is covered by a loading
   * screen (nothing to keep smooth), lower it back once people interact.
   */
  setRasterBudget(ms: number) {
    this.rasterBudgetMs = Math.max(1, ms);
    this.requestFrame();
  }

  /**
   * How much of what's in view is drawn: tiles with content in the visible range of visible
   * layers, and how many of those are built. For progress while a canvas first paints.
   */
  paintProgress(): { done: number; total: number } {
    const range = this.visibleRange();
    let done = 0;
    let total = 0;
    if (!range) return { done, total };
    for (const l of this.layers) {
      if (!l.visible || l.opacity <= 0) continue;
      for (const [tx, ty] of eachTile(range)) {
        const tk = tileKey(tx, ty);
        if (!l.tileSources.has(tk)) continue;
        total++;
        if (this.ready.has(lkey(l.id, tk))) done++;
      }
    }
    return { done, total };
  }

  private isIdle() {
    return (
      !this.lost &&
      !this.needsMore &&
      !this.belowDirty &&
      !this.aboveDirty &&
      (!this.live || this.live.drawn >= this.live.dabs.n) &&
      this.patches.loading === 0 &&
      this.scheduled === null
    );
  }

  /** Canvas px → clip space for the current camera and drawing buffer, as a column-major mat3. */
  private viewMatrix(): Float32Array {
    const [a, b, c, d, e, f] = cameraMatrix(this.cam);
    const { deviceW: W, deviceH: H, dpr } = this.size;
    const sx = (2 * dpr) / W;
    const sy = (-2 * dpr) / H;
    return new Float32Array([sx * a, sy * b, 0, sx * c, sy * d, 0, sx * e - 1, sy * f + 1, 1]);
  }

  private visibleRange(): TileRange | null {
    if (!this.meta) return null;
    const rect = visibleCanvasRect(this.cam, { w: this.size.cssW, h: this.size.cssH });
    return tilesInRect(rect, this.meta.width, this.meta.height);
  }

  private frame(sync: boolean) {
    if (this.destroyed || this.lost || !this.res || this.gl.isContextLost()) return;
    const t0 = performance.now();
    this.frameNo++;
    this.stats_.drawCalls = 0;
    this.needsMore = false;
    // Finishing an edit's rebuild: a bigger slice of the frame, so the swap comes sooner.
    const budget = this.stale.size ? Math.max(this.rasterBudgetMs, 12) : this.rasterBudgetMs;
    const deadline = sync ? Infinity : t0 + budget;
    this.ensureCaches();
    const r = this.res;
    const range = this.visibleRange();
    if (!this.exporting && r.references && this.referenceDirty) {
      const done = this.buildReferences(deadline);
      this.referenceDirty = !done;
      this.needsMore ||= !done;
      this.belowDirty = true;
      this.belowBuild = null;
    }
    const a = this.layers.findIndex((l) => l.id === this.activeId);
    const below = a < 0 ? this.layers : this.layers.slice(0, a);
    const above = a < 0 ? [] : this.layers.slice(a + 1);
    const active = a < 0 ? null : this.layers[a];

    let complete = this.exporting || !r.references || !this.referenceDirty;
    if (this.belowDirty) {
      const ok = this.composite(r.below!.fbo, below, true, range, deadline, "belowBuild");
      this.belowDirty = !ok.complete;
      this.needsMore ||= ok.retry;
      this.stats_.cacheRebuilds++;
    }
    // The above cache is a transparent buffer, so it can only hold "normal" layers; a
    // multiply/screen/add layer above the active one must blend with what's under it, so
    // those layers are then drawn straight onto the frame (correct, just not cached).
    const aboveDirect = above.some((l) => l.visible && l.opacity > 0 && l.blend !== "normal");
    if (aboveDirect) {
      // Not used this frame; rebuilt from scratch when it's needed again.
      this.aboveDirty = false;
      this.aboveBuild = null;
      this.aboveStale = true;
    } else if (this.aboveDirty || this.aboveStale) {
      if (this.aboveStale) this.aboveBuild = null;
      this.aboveStale = false;
      const ok = this.composite(r.above!.fbo, above, false, range, deadline, "aboveBuild");
      this.aboveDirty = !ok.complete;
      this.needsMore ||= ok.retry;
      this.stats_.cacheRebuilds++;
    }
    complete &&= !this.belowDirty && !this.aboveDirty;
    const live = this.live && active && this.live.layerId === active.id ? this.live : null;
    if (live) this.drawLiveDabs(live);

    // Present: BELOW (copy) → active layer tiles → ABOVE.
    const { deviceW: W, deviceH: H } = this.size;
    this.state.bindFramebuffer(null);
    this.state.viewport(0, 0, W, H);
    this.state.setBlend("off");
    this.blit(r.below!.tex);
    if (active && active.visible && active.opacity > 0) {
      if (live) {
        // Isolate the active layer (opacity 1, normal), apply the live stroke to it (paint
        // "over" or eraser "erase"), then composite it at the layer's opacity and blend.
        // This makes the preview match the committed result exactly.
        this.state.bindFramebuffer(r.active!.fbo);
        this.state.viewport(0, 0, W, H);
        this.state.clearColor(0, 0, 0, 0);
        this.gl.clear(this.gl.COLOR_BUFFER_BIT);
        const ok = this.drawLayer(active, range, deadline, r.active!.fbo, true);
        complete &&= ok.complete;
        this.needsMore ||= ok.retry;
        this.drawLivePreview(live, r.active!.fbo);
        this.state.bindFramebuffer(null);
        this.state.viewport(0, 0, W, H);
        this.state.setBlend(layerBlend(active.blend));
        this.blit(r.active!.tex, active.opacity);
      } else {
        const ok = this.drawLayer(active, range, deadline, null);
        complete &&= ok.complete;
        this.needsMore ||= ok.retry;
      }
      this.state.bindFramebuffer(null);
      this.state.viewport(0, 0, W, H);
    }
    if (aboveDirect) {
      for (const l of above) {
        if (!l.visible || l.opacity <= 0) continue;
        const ok = this.drawLayer(l, range, deadline, null);
        complete &&= ok.complete;
        this.needsMore ||= ok.retry;
      }
    } else {
      this.state.setBlend("over");
      this.blit(r.above!.tex);
    }

    this.stats_.lastFrameMs = performance.now() - t0;
    if (complete && this._status === "restoring") this.setStatus("ready");
    this.opts.onFrame?.(this.stats());
    if (this.needsMore) this.requestFrame();
    if (this.isIdle()) for (const w of this.waiters.splice(0)) w();
  }

  private blit(tex: WebGLTexture, opacity = 1) {
    const r = this.res!;
    const gl = this.gl;
    this.state.useProgram(r.prog.blit.p);
    gl.uniform1f(r.prog.blit.u.uOpacity, opacity);
    this.state.bindVertexArray(r.emptyVao);
    this.state.bindTexture(0, gl.TEXTURE_2D, tex);
    this.state.bindSampler(0, null);
    gl.uniform1i(r.prog.blit.u.uSrc, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    this.stats_.drawCalls++;
  }

  /** One optional viewport-sized cache; no out-of-artboard world tile grid is allocated. */
  private buildReferences(deadline: number): boolean {
    const gl = this.gl,
      r = this.res!,
      cache = r.references!;
    const meta = this.meta!;
    const visible = visibleCanvasRect(this.cam, { w: this.size.cssW, h: this.size.cssH });
    const eligible = (s: RenderSource) =>
      (s.kind === "patch" || s.kind === "placed") &&
      (s.x < 0 || s.y < 0 || s.x + s.w > meta.width || s.y + s.h > meta.height) &&
      intersectRect(s, visible).w > 0 &&
      intersectRect(s, visible).h > 0;
    let b = this.referenceBuild;
    this.state.bindFramebuffer(cache.fbo);
    this.state.viewport(0, 0, this.size.deviceW, this.size.deviceH);
    if (!b) {
      b = this.referenceBuild = { layer: 0, drawn: new Set() };
      this.state.clearColor(...this.pasteboard);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    const p = r.prog.reference;
    this.state.useProgram(p.p);
    this.state.bindVertexArray(r.emptyVao);
    this.state.bindTexture(1, gl.TEXTURE_2D, r.staging);
    this.state.bindSampler(1, null);
    gl.uniform1i(p.u.uPatch, 1);
    gl.uniformMatrix3fv(p.u.uView, false, this.viewMatrix());
    gl.uniform2f(p.u.uCanvas, meta.width, meta.height);
    while (b.layer < this.layers.length) {
      const layer = this.layers[b.layer];
      if (layer.reference && layer.visible && layer.opacity > 0 && layer.exterior) {
        // Start decoding visible pieces together, then paint in document order. Do not
        // restart already completed pieces when a later decode finishes or is evicted.
        for (const s of layer.plan.sources) {
          if ((s.kind === "patch" || s.kind === "placed") && eligible(s) && !b.drawn.has(s.opId))
            this.patches.get(s.hash);
        }
        this.state.setBlend(layerBlend(layer.blend));
        gl.uniform1f(p.u.uOpacity, layer.opacity);
        for (const s of layer.plan.sources) {
          if ((s.kind !== "patch" && s.kind !== "placed") || !eligible(s) || b.drawn.has(s.opId))
            continue;
          const state = this.patches.get(s.hash);
          if (state.state === "loading") return false;
          if (state.state !== "ready") {
            b.drawn.add(s.opId);
            continue;
          }
          const img = state.image;
          const m = s.kind === "placed" ? s.m : [1, 0, 0, 1, 0, 0];
          const ax = s.kind === "placed" ? s.ax : s.x;
          const ay = s.kind === "placed" ? s.ay : s.y;
          gl.uniformMatrix3fv(
            p.u.uPlace,
            false,
            new Float32Array([m[0], m[1], 0, m[2], m[3], 0, m[4], m[5], 1]),
          );
          for (let y = 0; y < img.h; y += TILE_SIZE)
            for (let x = 0; x < img.w; x += TILE_SIZE) {
              const key = `${s.opId}:${x}:${y}`;
              if (b.drawn.has(key)) continue;
              if (performance.now() > deadline) return false;
              const w = Math.min(TILE_SIZE, img.w - x),
                h = Math.min(TILE_SIZE, img.h - y);
              gl.pixelStorei(gl.UNPACK_ROW_LENGTH, img.w);
              gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, x);
              gl.pixelStorei(gl.UNPACK_SKIP_ROWS, y);
              gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, img.rgba);
              gl.uniform4f(p.u.uRect, ax + x, ay + y, w, h);
              gl.uniform2f(p.u.uSize, w, h);
              gl.drawArrays(gl.TRIANGLES, 0, 6);
              this.stats_.drawCalls++;
              b.drawn.add(key);
            }
          b.drawn.add(s.opId);
        }
      }
      b.layer++;
      b.drawn = new Set();
    }
    this.referenceBuild = null;
    return true;
  }

  /**
   * Builds a viewport cache, resuming the rebuild in `build` if one is in progress.
   * `complete` is false while tiles are still missing; layers are finished in order, so a
   * layer is never drawn over an area where the layer below it is still missing.
   */
  private composite(
    fbo: WebGLFramebuffer,
    layers: LayerState[],
    background: boolean,
    range: TileRange | null,
    deadline: number,
    build: "belowBuild" | "aboveBuild",
  ) {
    const gl = this.gl;
    const r = this.res!;
    const { deviceW: W, deviceH: H } = this.size;
    let b = this[build];
    this.state.bindFramebuffer(fbo);
    this.state.viewport(0, 0, W, H);
    if (!b) {
      b = this[build] = { layer: 0, drawn: new Set() };
      if (background && !this.exporting) this.state.clearColor(...this.pasteboard);
      else this.state.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      // Reference images are view-only beyond the artboard. The normal background and
      // artwork below still cover the artboard; export never consumes this cache.
      if (background && !this.exporting && r.references) {
        this.state.setBlend("off");
        this.blit(r.references.tex);
      }
      if (background && this.meta && !(this.exporting && this.meta.background.transparent)) {
        const bg = this.meta.background;
        const p = r.prog.bg;
        this.state.setBlend("off");
        this.state.useProgram(p.p);
        this.state.bindVertexArray(r.emptyVao);
        gl.uniformMatrix3fv(p.u.uView, false, this.viewMatrix());
        gl.uniform2f(p.u.uCanvas, this.meta.width, this.meta.height);
        gl.uniform1i(p.u.uChecker, bg.transparent ? 1 : 0);
        gl.uniform3f(p.u.uColor, ...rgb(bg.color));
        gl.uniform3f(p.u.uLight, ...rgb(CHECKER.light));
        gl.uniform3f(p.u.uDark, ...rgb(CHECKER.dark));
        gl.uniform1f(p.u.uCell, checkerCell(this.size.dpr));
        gl.uniform1f(p.u.uViewH, H);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
        this.stats_.drawCalls++;
      }
    }
    let retry = false;
    while (b.layer < layers.length) {
      const l = layers[b.layer];
      if (l.visible && l.opacity > 0) {
        const ok = this.drawLayer(l, range, deadline, fbo, false, b.drawn);
        retry ||= ok.retry;
        if (!ok.complete) return { complete: false, retry: true };
      }
      b.layer++;
      b.drawn = new Set();
    }
    this[build] = null;
    return { complete: true, retry };
  }

  /**
   * Draws a layer's visible tiles into `target` (null = screen), rasterizing missing tiles from
   * the document within the time budget. When the GPU budget can't hold all of this layer's
   * visible tiles at once, it draws what it has, unpins, and continues (streaming).
   */
  private drawLayer(
    l: LayerState,
    range: TileRange | null,
    deadline: number,
    target: WebGLFramebuffer | null,
    isolated = false,
    /** Tiles already drawn into `target` (cache rebuilds in progress): skipped, then added. */
    done?: Set<string>,
  ) {
    let complete = true;
    let retry = false;
    if (!range || !this.meta) return { complete, retry };
    const effScale = this.cam.scale * this.size.dpr;
    const lod = effScale < 0.5 ? Math.min(ATLAS_LEVELS - 1, Math.log2(1 / effScale)) : 0;
    const pinned = new Set<string>();
    // Out-of-date tiles in view (see `stale`): drawn old until all are rebuilt. Only when
    // drawing straight to the frame: cache rebuilds and sync frames rebuild in place.
    const swapping = done === undefined && deadline !== Infinity;
    const staleInView: string[] = [];
    let batch: { key: string; tx: number; ty: number }[] = [];
    let presented = false;
    const flush = () => {
      presented ||= batch.length > 0;
      this.drawTiles(l, batch, target, lod, effScale, isolated);
      if (done) for (const t of batch) done.add(tileKey(t.tx, t.ty));
      batch = [];
      pinned.clear();
    };
    for (const [tx, ty] of eachTile(range)) {
      const tk = tileKey(tx, ty);
      if (done?.has(tk)) continue;
      const srcs = l.tileSources.get(tk);
      if (!srcs) continue; // empty tile: nothing to draw, nothing allocated
      const key = lkey(l.id, tk);
      if (swapping && !this.ready.has(key) && this.stale.has(key) && this.residency.get(key)) {
        pinned.add(key); // the old pixels stay while the new ones are made
        if (!this.fresh.has(key) && performance.now() <= deadline) {
          let res = this.rasterize(FRESH + key, tx, ty, srcs, pinned);
          if (res === "nospace") {
            flush();
            pinned.add(key);
            res = this.rasterize(FRESH + key, tx, ty, srcs, pinned);
          }
          if (res === "ok") this.fresh.add(key);
        }
        staleInView.push(key);
        this.residency.touch(key, this.frameNo);
        batch.push({ key, tx, ty });
        if (batch.length >= MAX_INSTANCES) flush();
        continue;
      }
      if (!this.ready.has(key)) {
        if (performance.now() > deadline) {
          complete = false;
          retry = true;
          this.stats_.holes++;
          continue;
        }
        let res = this.rasterize(key, tx, ty, srcs, pinned);
        if (res === "nospace") {
          flush();
          res = this.rasterize(key, tx, ty, srcs, pinned);
        }
        if (res === "waiting") {
          complete = false; // a patch is still loading; its load requests a new frame
          this.stats_.holes++;
          continue;
        }
        if (res === "nospace") {
          complete = false;
          this.stats_.holes++;
          continue;
        }
      }
      this.residency.touch(key, this.frameNo);
      pinned.add(key);
      batch.push({ key, tx, ty });
      if (batch.length >= MAX_INSTANCES) flush();
    }
    const rebuilt = staleInView.length > 0 && staleInView.every((k) => this.fresh.has(k));
    const swap = () => {
      for (const k of staleInView) {
        this.residency.release(k);
        this.residency.rename(FRESH + k, k);
        this.ready.delete(FRESH + k);
        this.ready.add(k);
        this.mipsReady.delete(k);
        this.stale.delete(k);
        this.fresh.delete(k);
      }
    };
    // If nothing from this layer has been presented yet, the queued batch can use the
    // completed replacements NOW. Previously we always drew old pixels, swapped, and
    // waited for another animation frame even when rebuilding finished in this frame.
    // Once a batch was presented, keep the old all-at-once swap on the following frame:
    // drawing new transparent pixels over old ones would leave incorrect coverage.
    const presentRebuilt = rebuilt && !presented;
    if (presentRebuilt) swap();
    flush();
    if (staleInView.length && !presentRebuilt) {
      complete = false;
      retry = true;
      if (rebuilt) swap();
    }
    return { complete, retry };
  }

  private drawTiles(
    l: LayerState,
    tiles: { key: string; tx: number; ty: number }[],
    target: WebGLFramebuffer | null,
    lod: number,
    effScale: number,
    isolated = false,
  ) {
    if (!tiles.length) return;
    const gl = this.gl;
    const r = this.res!;
    // Mips (only when minifying past 50%): built lazily for the tiles drawn.
    const byPage = new Map<number, number[]>();
    const inst: number[] = [];
    tiles.forEach(({ key, tx, ty }) => {
      const slot = this.residency.get(key)!;
      let mip = 0;
      if (lod > 0) {
        if (!this.mipsReady.has(key)) this.buildMips(key, slot.page, slot.index);
        mip = 1;
      }
      let list = byPage.get(slot.page);
      if (!list) byPage.set(slot.page, (list = []));
      list.push(inst.length);
      inst.push(tx, ty, slot.index, mip);
    });
    const { deviceW: W, deviceH: H } = this.size;
    this.state.bindFramebuffer(target);
    this.state.viewport(0, 0, W, H);
    this.state.setBlend(isolated ? "over" : layerBlend(l.blend));
    const p = r.prog.tile;
    this.state.useProgram(p.p);
    this.state.bindVertexArray(r.tileVao);
    gl.uniformMatrix3fv(p.u.uView, false, this.viewMatrix());
    gl.uniform2f(p.u.uCanvas, this.meta!.width, this.meta!.height);
    gl.uniform1f(p.u.uTile, TILE_SIZE);
    gl.uniform1i(p.u.uAtlas, 0);
    gl.uniform1f(p.u.uLod, lod);
    gl.uniform1f(p.u.uOpacity, isolated ? 1 : l.opacity);
    const nearest = isPixelAligned(this.cam, this.size.dpr) || effScale >= 4;
    this.state.bindSampler(0, nearest ? r.samplerNearest : r.samplerLinear);
    gl.bindBuffer(gl.ARRAY_BUFFER, r.instanceBuf);
    for (const [page, offsets] of byPage) {
      const data = new Float32Array(offsets.length * 4);
      offsets.forEach((o, i) => data.set(inst.slice(o, o + 4), i * 4));
      gl.bufferData(gl.ARRAY_BUFFER, MAX_INSTANCES * 16, gl.DYNAMIC_DRAW); // orphan
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, data);
      this.state.bindTexture(0, gl.TEXTURE_2D_ARRAY, this.page(page));
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, offsets.length);
      this.stats_.drawCalls++;
    }
    this.state.bindSampler(0, null);
  }

  /**
   * Rebuilds one tile from the document: clear, then every intersecting patch in op order,
   * premultiplied and blended "over" (the same fold the CPU reference does).
   */
  private rasterize(
    key: string,
    tx: number,
    ty: number,
    srcs: RenderSource[],
    pinned: Set<string>,
  ): "ok" | "waiting" | "nospace" {
    const images: (DecodedImage | null)[] = [];
    for (const s of srcs) {
      if (s.kind !== "patch" && s.kind !== "placed") {
        images.push(null);
        continue;
      }
      const st = this.patches.get(s.hash);
      if (st.state === "loading") return "waiting";
      images.push(st.state === "ready" ? st.image : null);
    }
    const alloc = this.residency.allocate(key, this.frameNo, pinned);
    if (!alloc) return "nospace";
    if (alloc.evicted) this.onEvicted(alloc.evicted);
    const gl = this.gl;
    const r = this.res!;
    this.bindTileTarget(alloc.slot.page, alloc.slot.index);
    this.state.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const p = r.prog.patch;
    const ox = tx * TILE_SIZE;
    const oy = ty * TILE_SIZE;
    let missing = 0;
    srcs.forEach((s, i) => {
      if (s.kind === "stroke") {
        this.replayStroke(s, tx, ty);
        this.bindTileTarget(alloc.slot.page, alloc.slot.index);
        this.mergeStrokeTile(r.replayStroke, 0, s.brush);
        return;
      }
      if (s.kind === "polygon" || s.kind === "placed") {
        // Rasterized on the CPU for this tile's part of the shape or the resampled picture
        // (deterministic, ≡ reference).
        const x0 = Math.max(s.x, ox);
        const y0 = Math.max(s.y, oy);
        const x1 = Math.min(s.x + s.w, ox + TILE_SIZE);
        const y1 = Math.min(s.y + s.h, oy + TILE_SIZE);
        if (x1 <= x0 || y1 <= y0) return;
        let img: DecodedImage | null;
        if (s.kind === "polygon") img = polygonPatch(s, x0, y0, x1 - x0, y1 - y0);
        else {
          const pic = images[i];
          if (!pic) {
            missing++;
            return;
          }
          img = placedPatch(s, pic, x0, y0, x1 - x0, y1 - y0);
        }
        if (!img) return;
        this.state.bindFramebuffer(r.tileFbo);
        this.state.viewport(0, 0, TILE_SIZE, TILE_SIZE);
        this.state.setBlend("over");
        this.state.useProgram(p.p);
        this.state.bindVertexArray(r.emptyVao);
        this.state.bindSampler(1, null);
        this.state.bindTexture(1, gl.TEXTURE_2D, r.staging);
        gl.uniform1i(p.u.uPatch, 1);
        gl.uniform1f(p.u.uTile, TILE_SIZE);
        gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
        gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0);
        gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, img.w, img.h, gl.RGBA, gl.UNSIGNED_BYTE, img.rgba);
        gl.uniform4f(p.u.uDst, x0 - ox, y0 - oy, img.w, img.h);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
        this.stats_.drawCalls++;
        return;
      }
      this.state.bindFramebuffer(r.tileFbo);
      this.state.viewport(0, 0, TILE_SIZE, TILE_SIZE);
      this.state.setBlend("over");
      this.state.useProgram(p.p);
      this.state.bindVertexArray(r.emptyVao);
      this.state.bindSampler(1, null);
      this.state.bindTexture(1, gl.TEXTURE_2D, r.staging);
      gl.uniform1i(p.u.uPatch, 1);
      gl.uniform1f(p.u.uTile, TILE_SIZE);
      const img = images[i];
      if (!img) {
        missing++;
        return;
      }
      const x0 = Math.max(s.x, ox);
      const y0 = Math.max(s.y, oy);
      const x1 = Math.min(s.x + img.w, ox + TILE_SIZE);
      const y1 = Math.min(s.y + img.h, oy + TILE_SIZE);
      if (x1 <= x0 || y1 <= y0) return;
      gl.pixelStorei(gl.UNPACK_ROW_LENGTH, img.w);
      gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, x0 - s.x);
      gl.pixelStorei(gl.UNPACK_SKIP_ROWS, y0 - s.y);
      gl.texSubImage2D(
        gl.TEXTURE_2D,
        0,
        0,
        0,
        x1 - x0,
        y1 - y0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        img.rgba,
      );
      gl.uniform4f(p.u.uDst, x0 - ox, y0 - oy, x1 - x0, y1 - y0);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      this.stats_.drawCalls++;
    });
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
    gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0);
    gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0);
    this.stats_.missingBlobs += missing;
    this.ready.add(key);
    this.mipsReady.delete(key);
    if (this.stale.delete(key)) this.dropFresh(key);
    this.stats_.tilesRasterized++;
    return "ok";
  }

  /** Targets one atlas slice (a layer tile) with a 256² viewport. */
  private bindTileTarget(page: number, slice: number) {
    const gl = this.gl;
    this.state.bindFramebuffer(this.res!.tileFbo);
    gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, this.page(page), 0, slice);
    this.state.viewport(0, 0, TILE_SIZE, TILE_SIZE);
  }

  /** Targets one stroke-buffer slice with a 256² viewport. */
  private bindStrokeTarget(tex: WebGLTexture, slice: number) {
    const gl = this.gl;
    this.state.bindFramebuffer(this.res!.strokeFbo);
    gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, tex, 0, slice);
    this.state.viewport(0, 0, TILE_SIZE, TILE_SIZE);
  }

  /**
   * Merges a stroke tile into the bound layer tile at the brush opacity (Engine §4.6):
   * "over" for paint, "erase" (removes coverage) for eraser brushes.
   */
  private mergeStrokeTile(strokeTex: WebGLTexture, slice: number, brush: BrushParams) {
    const gl = this.gl;
    const p = this.res!.prog.merge;
    const opacity = brush.opacity;
    this.state.setBlend(brush.eraser ? "erase" : "over");
    this.state.useProgram(p.p);
    this.state.bindVertexArray(this.res!.emptyVao);
    this.state.bindSampler(2, null);
    this.state.bindTexture(2, gl.TEXTURE_2D_ARRAY, strokeTex);
    gl.uniform1i(p.u.uStroke, 2);
    gl.uniform1f(p.u.uSlice, slice);
    gl.uniform1f(p.u.uOpacity, opacity);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    this.stats_.drawCalls++;
  }

  /**
   * Draws dabs `[from, to)` of `dabs` that touch tile (tx, ty) into the bound stroke target,
   * in order, in batches of ≤ MAX_DABS. Live and replay both draw through here.
   */
  private drawDabs(
    dabs: DabList,
    from: number,
    to: number,
    tx: number,
    ty: number,
    brush: BrushParams,
    color: number,
    color2: number = color,
  ) {
    const gl = this.gl;
    const r = this.res!;
    const p = r.prog.dab;
    this.state.setBlend(brush.accumulate === "max" ? "max" : "over");
    this.state.useProgram(p.p);
    this.state.bindVertexArray(r.dabVao);
    gl.uniform2f(p.u.uOrigin, tx * TILE_SIZE, ty * TILE_SIZE);
    gl.uniform1f(p.u.uTile, TILE_SIZE);
    gl.uniform3f(p.u.uColor, ...rgb(color));
    gl.uniform3f(p.u.uColor2, ...rgb(color2));
    gl.uniform1i(p.u.uDither, r.strokeFormat === "rgba8" ? 1 : 0);
    gl.uniform2f(p.u.uGrain, brush.grain?.scale ?? 1, brush.grain?.depth ?? 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, r.dabBuf);
    const out = this.dabScratch;
    let k = 0;
    const flush = () => {
      if (!k) return;
      gl.bufferData(gl.ARRAY_BUFFER, MAX_DABS * DAB_STRIDE * 4, gl.DYNAMIC_DRAW); // orphan
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, out, 0, k * DAB_STRIDE);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, k);
      this.stats_.drawCalls++;
      this.stats_.dabsDrawn += k;
      k = 0;
    };
    const d = dabs.data;
    for (let i = from; i < to; i++) {
      if (!dabTouchesTile(d, i, tx, ty, TILE_SIZE)) continue;
      out.set(d.subarray(i * DAB_STRIDE, (i + 1) * DAB_STRIDE), k * DAB_STRIDE);
      if (++k === MAX_DABS) flush();
    }
    flush();
  }

  /** Decoded dabs of a stroke source (cached; null when its samples don't decode). */
  private dabsOf(src: StrokeSource): DabList | null {
    const hit = this.dabCache.get(src.opId);
    if (hit !== undefined) {
      this.dabCache.delete(src.opId); // LRU: re-insert as newest
      this.dabCache.set(src.opId, hit);
      return hit;
    }
    let dabs: DabList | null = null;
    try {
      const samples = concatSamples(src.samples.map((b) => decodeSamples(b)));
      dabs = generateDabs(src.brush, src.seed, samples);
    } catch {
      this.stats_.badStrokes++;
    }
    this.dabCache.set(src.opId, dabs);
    this.dabCacheSize += dabs?.n ?? 0;
    for (const [k, v] of this.dabCache) {
      if (this.dabCacheSize <= DAB_CACHE_LIMIT || k === src.opId) break;
      this.dabCache.delete(k);
      this.dabCacheSize -= v?.n ?? 0;
    }
    return dabs;
  }

  /** Replays one stroke's dabs for tile (tx, ty) into the cleared replay stroke tile. */
  private replayStroke(src: StrokeSource, tx: number, ty: number) {
    const r = this.res!;
    this.bindStrokeTarget(r.replayStroke, 0);
    this.state.clearColor(0, 0, 0, 0);
    this.gl.clear(this.gl.COLOR_BUFFER_BIT);
    const dabs = this.dabsOf(src);
    if (dabs) this.drawDabs(dabs, 0, dabs.n, tx, ty, src.brush, src.color, src.color2);
  }

  /** Draws the live stroke's new dabs into its stroke tiles, allocating tiles as needed. */
  private drawLiveDabs(live: LiveStroke) {
    const to = live.dabs.n;
    const from = live.drawn;
    if (to <= from || !this.meta) return;
    const W = Math.ceil(this.meta.width / TILE_SIZE);
    const H = Math.ceil(this.meta.height / TILE_SIZE);
    // Tiles touched by the new dabs (same test as replay: dabTouchesTile).
    const touched = new Set<string>();
    const d = live.dabs.data;
    for (let i = from; i < to; i++) {
      const o = i * DAB_STRIDE;
      const ext = d[o + 2] + DAB_MARGIN;
      const tx0 = Math.max(0, Math.floor((d[o] - ext) / TILE_SIZE));
      const tx1 = Math.min(W - 1, Math.floor((d[o] + ext) / TILE_SIZE));
      const ty0 = Math.max(0, Math.floor((d[o + 1] - ext) / TILE_SIZE));
      const ty1 = Math.min(H - 1, Math.floor((d[o + 1] + ext) / TILE_SIZE));
      for (let ty = ty0; ty <= ty1; ty++)
        for (let tx = tx0; tx <= tx1; tx++)
          if (dabTouchesTile(d, i, tx, ty, TILE_SIZE)) touched.add(tileKey(tx, ty));
    }
    for (const tk of touched) {
      let slot = live.tiles.get(tk);
      const fresh = !slot;
      if (!slot) {
        const n = live.tiles.size;
        slot = { page: Math.floor(n / TILES_PER_PAGE), index: n % TILES_PER_PAGE };
        live.tiles.set(tk, slot);
      }
      const tex = this.strokePage(slot.page);
      this.bindStrokeTarget(tex, slot.index);
      if (fresh) {
        this.state.clearColor(0, 0, 0, 0);
        this.gl.clear(this.gl.COLOR_BUFFER_BIT);
      }
      const [tx, ty] = tk.split(":").map(Number);
      this.drawDabs(live.dabs, from, to, tx, ty, live.brush, live.color, live.color2);
    }
    live.drawn = to;
  }

  /** Applies the live stroke to the isolated active layer: paint "over", eraser "erase". */
  private drawLivePreview(live: LiveStroke, target: WebGLFramebuffer) {
    if (!live.tiles.size) return;
    const gl = this.gl;
    const r = this.res!;
    const { deviceW: W, deviceH: H } = this.size;
    this.state.bindFramebuffer(target);
    this.state.viewport(0, 0, W, H);
    this.state.setBlend(live.brush.eraser ? "erase" : "over");
    const p = r.prog.tile;
    this.state.useProgram(p.p);
    this.state.bindVertexArray(r.tileVao);
    gl.uniformMatrix3fv(p.u.uView, false, this.viewMatrix());
    gl.uniform2f(p.u.uCanvas, this.meta!.width, this.meta!.height);
    gl.uniform1f(p.u.uTile, TILE_SIZE);
    gl.uniform1i(p.u.uAtlas, 0);
    gl.uniform1f(p.u.uLod, 0);
    gl.uniform1f(p.u.uOpacity, live.brush.opacity);
    this.state.bindSampler(0, r.samplerNearest); // stroke pages have no mips
    gl.bindBuffer(gl.ARRAY_BUFFER, r.instanceBuf);
    const byPage = new Map<number, number[]>();
    for (const [tk, slot] of live.tiles) {
      const [tx, ty] = tk.split(":").map(Number);
      let list = byPage.get(slot.page);
      if (!list) byPage.set(slot.page, (list = []));
      list.push(tx, ty, slot.index, 0);
    }
    for (const [page, inst] of byPage) {
      gl.bufferData(gl.ARRAY_BUFFER, MAX_INSTANCES * 16, gl.DYNAMIC_DRAW);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, new Float32Array(inst));
      this.state.bindTexture(0, gl.TEXTURE_2D_ARRAY, this.strokePage(page));
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, inst.length / 4);
      this.stats_.drawCalls++;
    }
    this.state.bindSampler(0, null);
  }

  /** Builds levels 1–8 of one atlas slice by 2×2 box averages (via a scratch target + copy). */
  private buildMips(key: string, page: number, slice: number) {
    const gl = this.gl;
    const r = this.res!;
    const tex = this.page(page);
    const p = r.prog.down;
    this.state.bindFramebuffer(r.scratchFbo);
    this.state.setBlend("off");
    this.state.useProgram(p.p);
    this.state.bindVertexArray(r.emptyVao);
    this.state.bindSampler(0, null);
    this.state.bindTexture(0, gl.TEXTURE_2D_ARRAY, tex);
    gl.uniform1i(p.u.uSrc, 0);
    gl.uniform1i(p.u.uSlice, slice);
    for (let level = 1; level < ATLAS_LEVELS; level++) {
      const s = TILE_SIZE >> level;
      this.state.viewport(0, 0, s, s);
      gl.uniform1i(p.u.uLevel, level - 1);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.copyTexSubImage3D(gl.TEXTURE_2D_ARRAY, level, 0, 0, slice, 0, 0, s, s);
      this.stats_.drawCalls++;
    }
    this.mipsReady.add(key);
    this.stats_.mipsBuilt++;
  }
}
