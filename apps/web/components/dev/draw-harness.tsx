"use client";

import { useEffect, useRef, useState } from "react";
import type * as Engine from "@drawtogether/engine";

/**
 * Test driver for M3 (input + stroke + dabs). Query parameters:
 * - `scene`: `small` (default; 900×640, 2 generated layers) or `perf` (4096², 20 layers, ~40%
 *   coverage each, T2 budget: the P2 scene).
 * - `stroke8=1`: force the RGBA8 + dither stroke buffer (the fallback when half float isn't
 *   renderable).
 * - `brush`: one of the engine's DEV_TEST_BRUSHES (default `test`). These are test
 *   configurations, not the product presets (M4).
 * Exposes `window.__DT_DRAW__` for Playwright. Timings are for whatever machine runs the
 * browser; they are not real-device sign-off (Perf §8.2).
 *
 * The trace recorder saves raw pointer events to a JSON file on this computer (a download);
 * nothing is uploaded. See packages/engine/test/fixtures/pen-traces/README.md.
 */
type Diff = { pixels: number; bad: number; maxDelta: number; firstBad: number };
type Pt = [x: number, y: number, pressure?: number];
type StrokeOpts = {
  pointerType?: "mouse" | "pen" | "touch";
  tiltX?: number;
  tiltY?: number;
  /** Pointer events dispatched per animation frame (default 2, like a 120 Hz pen at 60 Hz). */
  perFrame?: number;
  /** End with pointercancel instead of pointerup. */
  cancel?: boolean;
};
type FrameSummary = { p50: number; p95: number; p99: number; max: number };
type DrawPerfResult = {
  frames: number;
  events: number;
  intervalMs: FrameSummary;
  /** The same number of frames with nothing drawn (browser cadence baseline). */
  idleIntervalMs: FrameSummary;
  idleFramesOver25ms: number;
  cpuMs: FrameSummary;
  framesOver16_7ms: number;
  framesOver25ms: number;
  commitMs: number;
  stats: Engine.RendererStats;
};
type DrawApi = {
  ready: true;
  scene: { width: number; height: number; layers: number; ops: number; budget: number };
  gpu: { renderer: string | null; halfFloatTarget: boolean };
  stats(): Engine.RendererStats;
  whenIdle(): Promise<void>;
  setBrush(name: string, patch?: Partial<Engine.BrushParams>): Promise<void>;
  setColor(rgb: number): void;
  setLayer(index: number): void;
  setCamera(c: Partial<Engine.Camera>): void;
  /** Canvas px → client (CSS) px, for dispatching real input at canvas positions. */
  toClient(x: number, y: number): { x: number; y: number };
  /** Dispatches a synthetic pointer stroke on the canvas through the real InputRouter. */
  stroke(points: Pt[], opts?: StrokeOpts): Promise<void>;
  strokeOps(): number;
  lastOpChannels(): { pressure: boolean; tilt: boolean; twist: boolean; time: boolean } | null;
  pen(): Engine.PenObservation;
  penEvents(): string[];
  undo(): boolean;
  redo(): boolean;
  /** Time from an undo (or redo) to a complete, idle frame. */
  timeUndo(redo?: boolean): Promise<number>;
  undoProfile(): {
    synchronousMs: number;
    settleMs: number;
    frames: number;
    lastFrameMs: number;
    frameCpuMs: number[];
  } | null;
  setLayerProps(index: number, patch: Partial<Engine.LayerProps>): void;
  /** Commits `n` short strokes through the brush tool directly (fast setup for timings). */
  bulkStrokes(n: number, region: [number, number, number, number]): void;
  /** Fills a canvas-px polygon on the active layer (the lasso fill's op). */
  lassoFill(pts: number[], color: number): boolean;
  /** Eyedropper at a canvas position (via the renderer's composited frame). */
  pickColor(x: number, y: number): number | null;
  /** The reference frame's colour at a canvas position (same camera as the screen). */
  referenceColor(x: number, y: number): number;
  /** Fit the whole canvas in view and wait until the renderer is idle (or the timeout). */
  fitAndSettle(
    timeoutMs: number,
  ): Promise<{ ms: number; idle: boolean; stats: Engine.RendererStats }>;
  snapshot(maxSide: number): { w: number; h: number; sum: number } | null;
  /** Current frame vs the same frame after every tile is rebuilt from the document. */
  liveVsReplay(): Promise<Diff & { rasterizedBefore: number; rasterizedAfter: number }>;
  compareWithReference(): Diff;
  dabHashes(): Promise<string[]>;
  drawPerf(frames: number, opts?: { zoom?: "fit" | "100" }): Promise<DrawPerfResult>;
  loseContext(): Promise<void>;
  restoreContext(): Promise<void>;
};

declare global {
  interface Window {
    __DT_DRAW__?: DrawApi;
  }
}

const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : 0;
};
const summary = (xs: number[]): FrameSummary => ({
  p50: pct(xs, 0.5),
  p95: pct(xs, 0.95),
  p99: pct(xs, 0.99),
  max: xs.length ? Math.max(...xs) : 0,
});
const nextFrame = () => new Promise((r) => requestAnimationFrame(r));

export function DrawHarness() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState<string | null>(null);
  const [pressure, setPressure] = useState<string>("unknown");
  const [notice, setNotice] = useState<string | null>(null);
  const [recording, setRecording] = useState(false);
  const [ops, setOps] = useState(0);
  const recorder = useRef<Engine.RawSample[] | null>(null);
  const toolRef = useRef<Engine.BrushTool | null>(null);
  const storeRef = useRef<Engine.YDocStore | null>(null);
  const [brushName, setBrushName] = useState("test");
  const [brushNames, setBrushNames] = useState<string[]>(["test"]);

  useEffect(() => {
    let disposed = false;
    const cleanups: (() => void)[] = [];
    (async () => {
      const engine = await import("@drawtogether/engine");
      const params = new URLSearchParams(location.search);
      const perf = params.get("scene") === "perf";
      const gen = await engine.generateDoc(
        perf
          ? {
              width: 4096,
              height: 4096,
              layers: 20,
              coverage: 0.4,
              seed: 3,
              patchSize: 512,
              distinctPatches: 6,
            }
          : {
              width: 900,
              height: 640,
              layers: 2,
              coverage: 0.5,
              seed: 8,
              patchSize: 200,
              distinctPatches: 3,
              background: { color: 0xf3efe6, transparent: false },
            },
      );
      if (disposed) return;
      const store = gen.store;
      storeRef.current = store;
      const canvas = canvasRef.current!;
      const budget = engine.tierTileBudget(perf ? "T2" : "T3");
      let undoProfile: ReturnType<DrawApi["undoProfile"]> = null;
      let timedFrames: number[] | null = null;
      const renderer = new engine.Renderer(canvas, {
        store,
        blobs: gen.blobs,
        tileBudget: budget,
        forceRgba8StrokeBuffer: params.get("stroke8") === "1",
        onFrame: (stats) => timedFrames?.push(stats.lastFrameMs),
      });
      cleanups.push(() => renderer.destroy());
      cleanups.push(engine.observeViewport(canvas, (s) => renderer.resize(s)));
      const tool = new engine.BrushTool({ store, renderer, author: "dev-harness" });
      toolRef.current = tool;
      const penEvents: string[] = [];
      const router = new engine.InputRouter(canvas, {
        renderer,
        tool,
        onPenEvent: (e) => {
          penEvents.push(e);
          if (e === "pressure-binary") setNotice("Pen pressure unavailable");
        },
        onStroke: () => {
          setOps(store.ops(tool.layerId!).length);
          setPressure(router.classifier.pen.pressure);
        },
        onRawSample: (s) => recorder.current?.push(s),
        onError: (e) => setError(e instanceof Error ? e.message : String(e)),
      });
      cleanups.push(() => router.destroy());
      const layerIds = gen.layerIds;
      tool.layerId = layerIds[layerIds.length - 1];
      tool.color = 0x1d4ed8;
      const setBrush = async (name: string, patch: Partial<Engine.BrushParams> = {}) => {
        const b = engine.DEV_TEST_BRUSHES[name];
        if (!b) throw new Error(`unknown test brush ${name}`);
        tool.brush = await engine.prepareBrush({ ...b, ...patch });
      };
      setBrushNames(Object.keys(engine.DEV_TEST_BRUSHES));
      await setBrush(params.get("brush") ?? "test");
      setBrushName(params.get("brush") ?? "test");

      const dpr = () => renderer.viewport.dpr;
      await nextFrame();
      // Pixel-aligned start: 1 canvas px = 1 device px, offset by whole device px.
      renderer.setCamera({
        ...engine.IDENTITY_CAMERA,
        scale: 1 / dpr(),
        tx: 20 / dpr(),
        ty: 12 / dpr(),
      });
      const gpu = engine.probeGpu(renderer.gl);
      const lose = renderer.gl.getExtension("WEBGL_lose_context");
      const waitStatus = (want: Engine.RendererStatus) =>
        new Promise<void>((resolve) => {
          const t = setInterval(() => {
            if (renderer.status === want) {
              clearInterval(t);
              resolve();
            }
          }, 10);
        });
      const toClient = (x: number, y: number) => {
        const r = canvas.getBoundingClientRect();
        const p = engine.canvasToView(renderer.camera, { x, y });
        return { x: r.left + p.x, y: r.top + p.y };
      };
      let pointerId = 100;
      const dispatch = (type: string, pt: Pt, o: StrokeOpts, id: number, buttons: number) => {
        const c = toClient(pt[0], pt[1]);
        const pen = o.pointerType === "pen";
        canvas.dispatchEvent(
          new PointerEvent(type, {
            pointerId: id,
            pointerType: o.pointerType ?? "mouse",
            isPrimary: true,
            clientX: c.x,
            clientY: c.y,
            button: type === "pointermove" ? -1 : 0,
            buttons,
            pressure: pen ? (pt[2] ?? 0.5) : buttons ? 0.5 : 0,
            tiltX: pen ? (o.tiltX ?? 0) : 0,
            tiltY: pen ? (o.tiltY ?? 0) : 0,
            bubbles: true,
            cancelable: true,
          }),
        );
      };
      const stroke = async (points: Pt[], o: StrokeOpts = {}) => {
        const id = pointerId++;
        const per = o.perFrame ?? 2;
        dispatch("pointerdown", points[0], o, id, 1);
        for (let i = 1; i < points.length; i++) {
          dispatch("pointermove", points[i], o, id, 1);
          if (i % per === 0) await nextFrame();
        }
        await nextFrame();
        dispatch(o.cancel ? "pointercancel" : "pointerup", points[points.length - 1], o, id, 0);
        await renderer.whenIdle();
      };

      window.__DT_DRAW__ = {
        ready: true,
        scene: {
          width: store.meta!.width,
          height: store.meta!.height,
          layers: layerIds.length,
          ops: gen.opCount,
          budget,
        },
        gpu: { renderer: gpu.renderer, halfFloatTarget: gpu.halfFloatTarget },
        stats: () => renderer.stats(),
        whenIdle: () => renderer.whenIdle(),
        setBrush,
        setColor: (c) => (tool.color = c),
        setLayer: (i) => {
          tool.layerId = layerIds[i];
          renderer.setActiveLayer(layerIds[i]);
        },
        setCamera: (c) => renderer.setCamera({ ...renderer.camera, ...c }),
        toClient,
        stroke,
        strokeOps: () =>
          layerIds.reduce(
            (n, id) => n + store.ops(id).filter((o) => (o as { k?: string }).k === "stroke").length,
            0,
          ),
        lastOpChannels() {
          const ops = store.ops(tool.layerId!);
          const last = ops[ops.length - 1] as { k?: string; samples?: Uint8Array };
          if (last?.k !== "stroke" || !last.samples) return null;
          const { channels } = engine.peekSamplesHeader(last.samples);
          return {
            pressure: !!(channels & engine.CH_PRESSURE),
            tilt: !!(channels & engine.CH_TILT),
            twist: !!(channels & engine.CH_TWIST),
            time: !!(channels & engine.CH_TIME),
          };
        },
        pen: () => ({ ...router.classifier.pen }),
        penEvents: () => [...penEvents],
        undo: () => store.undo(),
        redo: () => store.redo(),
        async timeUndo(redo = false) {
          await renderer.whenIdle();
          const frames = renderer.stats().frames;
          timedFrames = [];
          const t0 = performance.now();
          if (redo) store.redo();
          else store.undo();
          const committed = performance.now();
          await renderer.whenIdle();
          const settled = performance.now();
          const stats = renderer.stats();
          undoProfile = {
            synchronousMs: committed - t0,
            settleMs: settled - committed,
            frames: stats.frames - frames,
            lastFrameMs: stats.lastFrameMs,
            frameCpuMs: timedFrames,
          };
          timedFrames = null;
          return settled - t0;
        },
        undoProfile: () => undoProfile,
        bulkStrokes(n, [rx, ry, rw, rh]) {
          for (let i = 0; i < n; i++) {
            const x = rx + ((i * 37) % rw);
            const y = ry + ((i * 53) % rh);
            if (!tool.begin({ pressure: false, tilt: false, twist: false }, 1)) return;
            for (let k = 0; k < 4; k++) tool.move(x + k * 4, y + (k % 2) * 4, 0, 0, 0, 0, k * 8);
            tool.end();
          }
        },
        lassoFill(pts, color) {
          const op = engine.lassoFillOp(pts, color, "harness");
          if (!op || !tool.layerId) return false;
          const layerId = tool.layerId;
          store.transact("local", (tx) => tx.addOp(layerId, op));
          return true;
        },
        setLayerProps(i, patch) {
          store.transact("local", (tx) => tx.updateLayer(layerIds[i], patch));
        },
        pickColor(x, y) {
          const r = canvas.getBoundingClientRect();
          const c = toClient(x, y);
          return renderer.pickColor(c.x - r.left, c.y - r.top);
        },
        referenceColor(x, y) {
          const frame = renderer.readPixels();
          const c = renderer.camera;
          const d = dpr();
          const scene = engine.referenceSceneFor(
            store,
            gen.patches,
            { w: frame.w, h: frame.h },
            { x: Math.round(c.tx * d), y: Math.round(c.ty * d) },
            d,
          );
          scene.strokeFormat = renderer.stats().strokeFormat ?? "rgba16f";
          const ref = engine.referenceFrame(scene);
          const r = canvas.getBoundingClientRect();
          const p = toClient(x, y);
          const k = (Math.floor((p.y - r.top) * d) * frame.w + Math.floor((p.x - r.left) * d)) * 4;
          return (ref[k] << 16) | (ref[k + 1] << 8) | ref[k + 2];
        },
        async fitAndSettle(timeoutMs) {
          const v = renderer.viewport;
          const m = store.meta!;
          const t0 = performance.now();
          renderer.setCamera(
            engine.fitCamera({ w: v.cssW, h: v.cssH }, { w: m.width, h: m.height }, 16),
          );
          const idle = await Promise.race([
            renderer.whenIdle().then(() => true),
            new Promise<boolean>((r) => setTimeout(() => r(false), timeoutMs)),
          ]);
          return { ms: performance.now() - t0, idle, stats: renderer.stats() };
        },
        snapshot(maxSide) {
          const s = renderer.snapshot(maxSide);
          if (!s) return null;
          let sum = 0;
          for (let i = 0; i < s.data.length; i++) sum = (sum + s.data[i]) % 1_000_000_007;
          return { w: s.w, h: s.h, sum };
        },
        async liveVsReplay() {
          await renderer.whenIdle();
          const rasterizedBefore = renderer.stats().tilesRasterized;
          const live = renderer.readPixels().data;
          renderer.rebuildAll();
          await renderer.whenIdle();
          const replay = renderer.readPixels().data;
          return {
            ...engine.diffFrames(live, replay, 0),
            rasterizedBefore,
            rasterizedAfter: renderer.stats().tilesRasterized,
          };
        },
        compareWithReference() {
          const frame = renderer.readPixels();
          const c = renderer.camera;
          const d = dpr();
          const scene = engine.referenceSceneFor(
            store,
            gen.patches,
            { w: frame.w, h: frame.h },
            { x: Math.round(c.tx * d), y: Math.round(c.ty * d) },
            d,
          );
          scene.strokeFormat = renderer.stats().strokeFormat ?? "rgba16f";
          return engine.diffFrames(frame.data, engine.referenceFrame(scene));
        },
        dabHashes: () => engine.devDabHashes(),
        async drawPerf(frames, opts = {}) {
          const v = renderer.viewport;
          const m = store.meta!;
          if (opts.zoom === "fit")
            renderer.setCamera(
              engine.fitCamera({ w: v.cssW, h: v.cssH }, { w: m.width, h: m.height }, 16),
            );
          else
            renderer.setCamera({
              ...engine.IDENTITY_CAMERA,
              scale: 1 / dpr(),
              tx: v.cssW / 2 - m.width / 2 / dpr(),
              ty: v.cssH / 2 - m.height / 2 / dpr(),
            });
          await setBrush("big");
          await renderer.whenIdle();
          // A fast looping stroke through the visible area: 2 pointer events per frame.
          const vis = engine.visibleCanvasRect(renderer.camera, { w: v.cssW, h: v.cssH });
          const cx = vis.x + vis.w / 2;
          const cy = vis.y + vis.h / 2;
          const rx = vis.w * 0.35;
          const ry = vis.h * 0.35;
          const pt = (i: number): Pt => {
            const t = i / (frames * 2);
            return [
              cx + rx * Math.sin(t * Math.PI * 6),
              cy + ry * Math.sin(t * Math.PI * 4),
              0.5 + 0.4 * Math.sin(t * 40),
            ];
          };
          // Baseline: the same number of animation frames with nothing to draw (the browser's
          // own frame cadence on this machine).
          const idle: number[] = [];
          let prev = performance.now();
          for (let f = 0; f < frames; f++) {
            await nextFrame();
            const now = performance.now();
            idle.push(now - prev);
            prev = now;
          }
          const id = pointerId++;
          const o: StrokeOpts = { pointerType: "pen" };
          const intervals: number[] = [];
          const cpu: number[] = [];
          dispatch("pointerdown", pt(0), o, id, 1);
          await nextFrame();
          let last = performance.now();
          let events = 1;
          for (let f = 0; f < frames; f++) {
            dispatch("pointermove", pt(events++), o, id, 1);
            dispatch("pointermove", pt(events++), o, id, 1);
            await nextFrame();
            const now = performance.now();
            intervals.push(now - last);
            last = now;
            cpu.push(renderer.stats().lastFrameMs);
          }
          const t0 = performance.now();
          dispatch("pointerup", pt(events - 1), o, id, 0);
          const commitMs = performance.now() - t0;
          await renderer.whenIdle();
          return {
            frames,
            events,
            intervalMs: summary(intervals),
            idleIntervalMs: summary(idle),
            idleFramesOver25ms: idle.filter((x) => x > 25).length,
            cpuMs: summary(cpu),
            framesOver16_7ms: intervals.filter((x) => x > 16.7).length,
            framesOver25ms: intervals.filter((x) => x > 25).length,
            commitMs,
            stats: renderer.stats(),
          };
        },
        async loseContext() {
          lose!.loseContext();
          await waitStatus("restoring");
        },
        async restoreContext() {
          lose!.restoreContext();
          await waitStatus("ready");
          await renderer.whenIdle();
        },
      };
      await renderer.whenIdle();
      setState("ready");
    })().catch((e) => {
      setError(e instanceof Error ? e.message : String(e));
      setState("error");
    });
    return () => {
      disposed = true;
      for (const c of cleanups.reverse()) c();
      delete window.__DT_DRAW__;
    };
  }, []);

  const changeBrush = async (name: string) => {
    setBrushName(name);
    await window.__DT_DRAW__?.setBrush(name);
  };

  const toggleRecording = () => {
    if (!recording) {
      recorder.current = [];
      setRecording(true);
      return;
    }
    const events = recorder.current ?? [];
    recorder.current = null;
    setRecording(false);
    const trace = {
      device: "FILL IN (e.g. Wacom Intuos Pro M)",
      browser: "FILL IN (e.g. Chrome 140 on Windows 11)",
      expected: { pressure: "FILL IN: real | binary", tilt: "FILL IN (optional): real | none" },
      recordedWith: "CanvasTogether /dev/draw trace recorder (M3)",
      events,
    };
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(trace, null, 1)], { type: "application/json" }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = `pen-trace-${events.length}-events.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="mt-4">
      <p data-testid="draw-status" data-state={state} className="text-sm text-dim">
        {state === "error" ? `Error: ${error}` : state === "ready" ? "Ready" : "Loading…"}
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-3 text-sm">
        <label className="flex items-center gap-1">
          Test brush
          <select
            value={brushName}
            onChange={(e) => void changeBrush(e.target.value)}
            className="rounded border border-line bg-transparent px-1"
          >
            {brushNames.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-1">
          Colour
          <input
            type="color"
            defaultValue="#1d4ed8"
            onChange={(e) => {
              if (toolRef.current) toolRef.current.color = parseInt(e.target.value.slice(1), 16);
            }}
          />
        </label>
        <button
          type="button"
          className="rounded border border-line px-2"
          onClick={() => {
            storeRef.current?.undo();
            if (toolRef.current?.layerId)
              setOps(storeRef.current?.ops(toolRef.current.layerId).length ?? 0);
          }}
        >
          Undo
        </button>
        <span data-testid="pen-pressure" data-pressure={pressure}>
          Pen pressure:{" "}
          {pressure === "real" ? (
            "detected"
          ) : pressure === "binary" ? (
            <span className="text-amber-500">No pressure</span>
          ) : (
            "not seen yet"
          )}
        </span>
        <span className="text-dim">Ops on this layer: {ops}</span>
        <button type="button" className="rounded border border-line px-2" onClick={toggleRecording}>
          {recording ? "Stop & download trace" : "Record trace"}
        </button>
      </div>
      {notice && (
        <p role="status" data-testid="pen-notice" className="mt-2 text-sm text-amber-500">
          {notice}: strokes from this pen use constant pressure.{" "}
          <button type="button" className="underline" onClick={() => setNotice(null)}>
            Dismiss
          </button>
        </p>
      )}
      <canvas
        ref={canvasRef}
        data-testid="draw-canvas"
        style={{
          width: 760,
          height: 560,
          display: "block",
          background: "#2a2a2e",
          touchAction: "none",
        }}
        className="mt-2"
      />
    </div>
  );
}
