import {
  isPixelAligned,
  IDENTITY_CAMERA,
  cameraMatrix,
  visibleCanvasRect,
  type Camera,
} from "../camera/camera";
import type { ViewportSize } from "../camera/viewport";
import { ENGINE_CONTEXT_ATTRIBUTES } from "../caps/gpu";
import type { BlobStore } from "../doc/blobs";
import type { YDocStore } from "../doc/store";
import type { DocMeta } from "../doc/types";
import { createProgram } from "./gl";
import type { DecodedImage } from "../raster/png";
import { PatchCache } from "./patches";
import { CHECKER, checkerCell } from "./reference";
import * as S from "./shaders/index.generated";
import { planLayer, type LayerPlan, type PatchSource } from "./sources";
import { GLState } from "./state";
import {
  ATLAS_LEVELS,
  eachTile,
  tierTileBudget,
  tileKey,
  TILE_SIZE,
  TILES_PER_PAGE,
  tilesInRect,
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
 * - Runs wherever a WebGL2 context exists (main thread now, a worker host in M6): no DOM use
 *   beyond the canvas element's context events.
 */

export type RendererStatus = "ready" | "restoring" | "unsupported";

export type RendererOptions = {
  store: YDocStore;
  blobs: BlobStore | null;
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
  idle: boolean;
  glState: { calls: number; skipped: number };
};

type LayerState = {
  id: string;
  visible: boolean;
  opacity: number;
  plan: LayerPlan;
  /** tileKey → sources intersecting that tile, in op order. Tiles not listed are empty. */
  tileSources: Map<string, PatchSource[]>;
};

type Programs = {
  tile: { p: WebGLProgram; u: Record<string, WebGLUniformLocation | null> };
  blit: { p: WebGLProgram; u: Record<string, WebGLUniformLocation | null> };
  bg: { p: WebGLProgram; u: Record<string, WebGLUniformLocation | null> };
  patch: { p: WebGLProgram; u: Record<string, WebGLUniformLocation | null> };
  down: { p: WebGLProgram; u: Record<string, WebGLUniformLocation | null> };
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
  below: { tex: WebGLTexture; fbo: WebGLFramebuffer } | null;
  above: { tex: WebGLTexture; fbo: WebGLFramebuffer } | null;
  cacheSize: [number, number];
};

const MAX_INSTANCES = 4096;
const lkey = (layerId: string, tk: string) => `${layerId}|${tk}`;
const rgb = (c: number): [number, number, number] => [
  ((c >> 16) & 255) / 255,
  ((c >> 8) & 255) / 255,
  (c & 255) / 255,
];

type Canvas = HTMLCanvasElement | OffscreenCanvas;

export class Renderer {
  readonly gl: WebGL2RenderingContext;
  private readonly state: GLState;
  private res: GpuRes | null = null;
  private readonly residency: TileResidency;
  private readonly ready = new Set<string>(); // layer|tile keys whose slot holds current pixels
  private readonly mipsReady = new Set<string>();
  private readonly patches: PatchCache;
  private layers: LayerState[] = [];
  private meta: DocMeta | null = null;
  private activeId: string | null = null;
  private cam: Camera = IDENTITY_CAMERA;
  private size: ViewportSize = { cssW: 1, cssH: 1, deviceW: 1, deviceH: 1, dpr: 1, capped: false };
  private belowDirty = true;
  private aboveDirty = true;
  private lost = false;
  private _status: RendererStatus = "ready";
  private scheduled: number | null = null;
  private waiters: (() => void)[] = [];
  private destroyed = false;
  private readonly unsub: (() => void)[] = [];
  private readonly rasterBudgetMs: number;
  private readonly pasteboard: [number, number, number, number];
  private frameNo = 0;
  private needsMore = false;
  private stats_ = {
    lastFrameMs: 0,
    drawCalls: 0,
    tilesRasterized: 0,
    mipsBuilt: 0,
    cacheRebuilds: 0,
    contextRestores: 0,
    missingBlobs: 0,
  };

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
    this.belowDirty = this.aboveDirty = true;
    this.requestFrame();
  }

  /** Sets the drawing-buffer size (from observeViewport). */
  resize(size: ViewportSize) {
    this.size = size;
    if (this.canvas.width !== size.deviceW) this.canvas.width = size.deviceW;
    if (this.canvas.height !== size.deviceH) this.canvas.height = size.deviceH;
    this.belowDirty = this.aboveDirty = true;
    this.requestFrame();
  }

  /** The layer drawn live between the caches (the layer being painted on). */
  setActiveLayer(id: string | null) {
    if (id === this.activeId) return;
    this.activeId = id;
    this.belowDirty = this.aboveDirty = true;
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
    this.belowDirty = this.aboveDirty = true;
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
      if (prev && !metaChanged) {
        prev.visible = v.visible;
        prev.opacity = v.opacity;
        next.push(prev);
        old.delete(v.id);
      } else {
        if (prev) this.dropLayerTiles(prev.id);
        old.delete(v.id);
        next.push(this.buildLayer(v.id, v.visible, v.opacity));
      }
    }
    for (const gone of old.keys()) this.dropLayerTiles(gone);
    this.layers = next;
    if (this.activeId && !next.some((l) => l.id === this.activeId)) this.activeId = null;
    this.belowDirty = this.aboveDirty = true;
    this.requestFrame();
  }

  private buildLayer(id: string, visible: boolean, opacity: number): LayerState {
    const store = this.opts.store;
    const plan = planLayer(store.ops(id), (h) => store.blobRef(h));
    const tileSources = new Map<string, PatchSource[]>();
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
    return { id, visible, opacity, plan, tileSources };
  }

  private invalidateLayer(id: string) {
    const i = this.layers.findIndex((l) => l.id === id);
    if (i < 0) return this.syncFromStore();
    const l = this.layers[i];
    this.dropLayerTiles(id);
    this.layers[i] = this.buildLayer(id, l.visible, l.opacity);
    if (id !== this.activeId) this.belowDirty = this.aboveDirty = true;
    this.requestFrame();
  }

  private dropLayerTiles(id: string) {
    const prefix = `${id}|`;
    for (const k of [...this.residency.keys()]) {
      if (!k.startsWith(prefix)) continue;
      this.residency.release(k);
      this.ready.delete(k);
      this.mipsReady.delete(k);
    }
  }

  private onPatchLoaded() {
    // Tiles waiting on a patch were never marked ready, so the next frame builds them.
    this.belowDirty = this.aboveDirty = true;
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
      tile: program(S.tileVert, S.tileFrag, [
        "uView",
        "uCanvas",
        "uTile",
        "uAtlas",
        "uLod",
        "uOpacity",
      ]),
      blit: program(S.fullscreenVert, S.blitFrag, ["uSrc"]),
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
    gl.bindVertexArray(null);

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
      below: null,
      above: null,
      cacheSize: [0, 0],
    };
  }

  /** Deletes GPU objects (no-op on a lost context, where they're already gone). */
  private releaseGpu() {
    const r = this.res;
    this.res = null;
    if (!r || this.gl.isContextLost()) return;
    const gl = this.gl;
    for (const t of [...r.pages, r.staging, r.scratch, r.below?.tex, r.above?.tex])
      if (t) gl.deleteTexture(t);
    for (const f of [r.tileFbo, r.scratchFbo, r.below?.fbo, r.above?.fbo])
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
    if (r.below && r.cacheSize[0] === w && r.cacheSize[1] === h) return;
    const gl = this.gl;
    for (const c of [r.below, r.above]) {
      if (!c) continue;
      this.state.forgetTexture(c.tex);
      gl.deleteTexture(c.tex);
      gl.deleteFramebuffer(c.fbo);
    }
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
    r.below = make();
    r.above = make();
    r.cacheSize = [w, h];
    this.belowDirty = this.aboveDirty = true;
  }

  /* --------------------------------------------------------- context loss */

  private onLost = (e: Event) => {
    e.preventDefault(); // allows webglcontextrestored to fire
    this.lost = true;
    this.res = null; // GL objects are gone with the context
    this.residency.clear();
    this.ready.clear();
    this.mipsReady.clear();
    this.setStatus("restoring");
  };

  private onRestored = () => {
    if (this.destroyed) return;
    this.lost = false;
    this.stats_.contextRestores++;
    this.initGpu();
    this.belowDirty = this.aboveDirty = true;
    this.requestFrame(); // status returns to "ready" once a complete frame is drawn
  };

  private setStatus(s: RendererStatus) {
    if (this._status === s) return;
    this._status = s;
    this.opts.onStatus?.(s);
  }

  /* --------------------------------------------------------------- frames */

  private isIdle() {
    return (
      !this.lost &&
      !this.needsMore &&
      !this.belowDirty &&
      !this.aboveDirty &&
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
    const deadline = sync ? Infinity : t0 + this.rasterBudgetMs;
    this.ensureCaches();
    const r = this.res;
    const range = this.visibleRange();
    const a = this.layers.findIndex((l) => l.id === this.activeId);
    const below = a < 0 ? this.layers : this.layers.slice(0, a);
    const above = a < 0 ? [] : this.layers.slice(a + 1);
    const active = a < 0 ? null : this.layers[a];

    let complete = true;
    if (this.belowDirty) {
      const ok = this.composite(r.below!.fbo, below, true, range, deadline);
      this.belowDirty = !ok.complete;
      this.needsMore ||= ok.retry;
      this.stats_.cacheRebuilds++;
    }
    if (this.aboveDirty) {
      const ok = this.composite(r.above!.fbo, above, false, range, deadline);
      this.aboveDirty = !ok.complete;
      this.needsMore ||= ok.retry;
      this.stats_.cacheRebuilds++;
    }
    complete &&= !this.belowDirty && !this.aboveDirty;

    // Present: BELOW (copy) → active layer tiles → ABOVE.
    const { deviceW: W, deviceH: H } = this.size;
    this.state.bindFramebuffer(null);
    this.state.viewport(0, 0, W, H);
    this.state.setBlend("off");
    this.blit(r.below!.tex);
    if (active && active.visible && active.opacity > 0) {
      const ok = this.drawLayer(active, range, deadline, null);
      complete &&= ok.complete;
      this.needsMore ||= ok.retry;
      this.state.bindFramebuffer(null);
      this.state.viewport(0, 0, W, H);
    }
    this.state.setBlend("over");
    this.blit(r.above!.tex);

    this.stats_.lastFrameMs = performance.now() - t0;
    if (complete && this._status === "restoring") this.setStatus("ready");
    this.opts.onFrame?.(this.stats());
    if (this.needsMore) this.requestFrame();
    if (this.isIdle()) for (const w of this.waiters.splice(0)) w();
  }

  private blit(tex: WebGLTexture) {
    const r = this.res!;
    const gl = this.gl;
    this.state.useProgram(r.prog.blit.p);
    this.state.bindVertexArray(r.emptyVao);
    this.state.bindTexture(0, gl.TEXTURE_2D, tex);
    this.state.bindSampler(0, null);
    gl.uniform1i(r.prog.blit.u.uSrc, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    this.stats_.drawCalls++;
  }

  /** Rebuilds a viewport cache. `complete` is false when tiles are still missing. */
  private composite(
    fbo: WebGLFramebuffer,
    layers: LayerState[],
    background: boolean,
    range: TileRange | null,
    deadline: number,
  ) {
    const gl = this.gl;
    const r = this.res!;
    const { deviceW: W, deviceH: H } = this.size;
    this.state.bindFramebuffer(fbo);
    this.state.viewport(0, 0, W, H);
    if (background) this.state.clearColor(...this.pasteboard);
    else this.state.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (background && this.meta) {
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
    let complete = true;
    let retry = false;
    for (const l of layers) {
      if (!l.visible || l.opacity <= 0) continue;
      const ok = this.drawLayer(l, range, deadline, fbo);
      complete &&= ok.complete;
      retry ||= ok.retry;
    }
    return { complete, retry };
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
  ) {
    let complete = true;
    let retry = false;
    if (!range || !this.meta) return { complete, retry };
    const effScale = this.cam.scale * this.size.dpr;
    const lod = effScale < 0.5 ? Math.min(ATLAS_LEVELS - 1, Math.log2(1 / effScale)) : 0;
    const pinned = new Set<string>();
    let batch: { key: string; tx: number; ty: number }[] = [];
    const flush = () => {
      this.drawTiles(l, batch, target, lod, effScale);
      batch = [];
      pinned.clear();
    };
    for (const [tx, ty] of eachTile(range)) {
      const tk = tileKey(tx, ty);
      const srcs = l.tileSources.get(tk);
      if (!srcs) continue; // empty tile: nothing to draw, nothing allocated
      const key = lkey(l.id, tk);
      if (!this.ready.has(key)) {
        if (performance.now() > deadline) {
          complete = false;
          retry = true;
          continue;
        }
        let res = this.rasterize(key, tx, ty, srcs, pinned);
        if (res === "nospace") {
          flush();
          res = this.rasterize(key, tx, ty, srcs, pinned);
        }
        if (res === "waiting") {
          complete = false; // a patch is still loading; its load requests a new frame
          continue;
        }
        if (res === "nospace") {
          complete = false;
          continue;
        }
      }
      this.residency.touch(key, this.frameNo);
      pinned.add(key);
      batch.push({ key, tx, ty });
      if (batch.length >= MAX_INSTANCES) flush();
    }
    flush();
    return { complete, retry };
  }

  private drawTiles(
    l: LayerState,
    tiles: { key: string; tx: number; ty: number }[],
    target: WebGLFramebuffer | null,
    lod: number,
    effScale: number,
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
    this.state.setBlend("over");
    const p = r.prog.tile;
    this.state.useProgram(p.p);
    this.state.bindVertexArray(r.tileVao);
    gl.uniformMatrix3fv(p.u.uView, false, this.viewMatrix());
    gl.uniform2f(p.u.uCanvas, this.meta!.width, this.meta!.height);
    gl.uniform1f(p.u.uTile, TILE_SIZE);
    gl.uniform1i(p.u.uAtlas, 0);
    gl.uniform1f(p.u.uLod, lod);
    gl.uniform1f(p.u.uOpacity, l.opacity);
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
    srcs: PatchSource[],
    pinned: Set<string>,
  ): "ok" | "waiting" | "nospace" {
    const images: (DecodedImage | null)[] = [];
    for (const s of srcs) {
      const st = this.patches.get(s.hash);
      if (st.state === "loading") return "waiting";
      images.push(st.state === "ready" ? st.image : null);
    }
    const alloc = this.residency.allocate(key, this.frameNo, pinned);
    if (!alloc) return "nospace";
    if (alloc.evicted) {
      this.ready.delete(alloc.evicted);
      this.mipsReady.delete(alloc.evicted);
    }
    const gl = this.gl;
    const r = this.res!;
    const tex = this.page(alloc.slot.page);
    this.state.bindFramebuffer(r.tileFbo);
    gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, tex, 0, alloc.slot.index);
    this.state.viewport(0, 0, TILE_SIZE, TILE_SIZE);
    this.state.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    this.state.setBlend("over");
    const p = r.prog.patch;
    this.state.useProgram(p.p);
    this.state.bindVertexArray(r.emptyVao);
    this.state.bindSampler(1, null);
    this.state.bindTexture(1, gl.TEXTURE_2D, r.staging);
    gl.uniform1i(p.u.uPatch, 1);
    gl.uniform1f(p.u.uTile, TILE_SIZE);
    const ox = tx * TILE_SIZE;
    const oy = ty * TILE_SIZE;
    let missing = 0;
    srcs.forEach((s, i) => {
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
    this.stats_.tilesRasterized++;
    return "ok";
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
