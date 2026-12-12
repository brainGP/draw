"use client";

import { useEffect, useRef, useState } from "react";
import type * as Engine from "@drawtogether/engine";

/**
 * Test driver for the M2 renderer core. Query parameters:
 * - `scene`: `static` (default; 700×500, 4 layers), `transparent` (checkerboard background), or
 *   `perf` (4096², 10 layers, ~40% coverage each, the M2 zoom/pan scene).
 * - `budget`: GPU tile budget (default: T2 for `perf`, else T3).
 * Exposes `window.__DT_RENDER__` for Playwright. Results are correctness checks and timings on
 * whatever machine runs the browser; they are not real-device sign-off (Perf §8.2).
 */
type Diff = { pixels: number; bad: number; maxDelta: number; firstBad: number };
type ZoomPanResult = {
  frames: number;
  intervalMs: { p50: number; p95: number; max: number };
  cpuMs: { p50: number; p95: number; max: number };
  framesOver16_7ms: number;
  stats: Engine.RendererStats;
};
type RenderApi = {
  ready: true;
  scene: { width: number; height: number; layers: number; ops: number; budget: number };
  gpu: { renderer: string | null; maxTextureSize: number };
  stats(): Engine.RendererStats;
  whenIdle(): Promise<void>;
  setCamera(c: Partial<Engine.Camera>): void;
  fit(): void;
  setActive(index: number | null): void;
  setLayer(index: number, patch: { visible?: boolean; opacity?: number }): void;
  moveLayer(index: number, to: number): void;
  /** Frame vs the CPU reference at the current (pixel-aligned) camera. */
  compareWithReference(): Diff;
  /** At an integer zoom k ≥ 4 (nearest sampling): every device px vs the canvas px it shows. */
  compareZoomed(k: number): Diff;
  /** Mean RGB of the artboard on screen vs the canvas reference (any camera; mip sanity). */
  meanColorDelta(): { screen: number[]; reference: number[]; maxDelta: number };
  snapshot(): void;
  diffWithSnapshot(): Diff;
  /** A pixel at view (CSS) coordinates: RGBA. */
  pixelAt(x: number, y: number): number[];
  loseContext(): Promise<void>;
  restoreContext(): Promise<void>;
  zoomPan(frames: number): Promise<ZoomPanResult>;
  status(): Engine.RendererStatus;
};

declare global {
  interface Window {
    __DT_RENDER__?: RenderApi;
  }
}

const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : 0;
};

export function RenderHarness() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<Engine.RendererStatus>("ready");

  useEffect(() => {
    let disposed = false;
    const cleanups: (() => void)[] = [];
    (async () => {
      const engine = await import("@drawtogether/engine");
      const params = new URLSearchParams(location.search);
      const sceneName = params.get("scene") ?? "static";
      const perf = sceneName === "perf";
      const gen = await engine.generateDoc(
        perf
          ? {
              width: 4096,
              height: 4096,
              layers: 10,
              coverage: 0.4,
              seed: 2,
              patchSize: 512,
              distinctPatches: 6,
            }
          : {
              width: 700,
              height: 500,
              layers: 4,
              coverage: 0.7,
              seed: 5,
              patchSize: 160,
              distinctPatches: 4,
              background:
                sceneName === "transparent"
                  ? { color: 0xffffff, transparent: true }
                  : { color: 0xf3efe6, transparent: false },
            },
      );
      if (disposed) return;
      const canvas = canvasRef.current!;
      const budget = Number(params.get("budget")) || engine.tierTileBudget(perf ? "T2" : "T3");
      const renderer = new engine.Renderer(canvas, {
        store: gen.store,
        blobs: gen.blobs,
        tileBudget: budget,
        onStatus: setStatus,
      });
      cleanups.push(() => renderer.destroy());
      cleanups.push(engine.observeViewport(canvas, (s) => renderer.resize(s)));
      renderer.setActiveLayer(gen.layerIds[1] ?? null);
      // Pixel-aligned start: 1 canvas px = 1 device px, offset by whole device px.
      const dpr = () => renderer.viewport.dpr;
      const aligned = () =>
        renderer.setCamera({
          ...engine.IDENTITY_CAMERA,
          scale: 1 / dpr(),
          tx: 20 / dpr(),
          ty: 12 / dpr(),
        });
      await new Promise((r) => requestAnimationFrame(r));
      aligned();
      const gpu = engine.probeGpu(renderer.gl);
      let snap: Uint8Array | null = null;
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

      window.__DT_RENDER__ = {
        ready: true,
        scene: {
          width: gen.store.meta!.width,
          height: gen.store.meta!.height,
          layers: gen.layerIds.length,
          ops: gen.opCount,
          budget,
        },
        gpu: { renderer: gpu.renderer, maxTextureSize: gpu.maxTextureSize },
        stats: () => renderer.stats(),
        whenIdle: () => renderer.whenIdle(),
        setCamera: (c) => renderer.setCamera({ ...renderer.camera, ...c }),
        fit: () => {
          const v = renderer.viewport;
          renderer.setCamera(
            engine.fitCamera(
              { w: v.cssW, h: v.cssH },
              { w: gen.store.meta!.width, h: gen.store.meta!.height },
              16,
            ),
          );
        },
        setActive: (i) => renderer.setActiveLayer(i === null ? null : gen.layerIds[i]),
        setLayer: (i, patch) =>
          gen.store.transact("local", (tx) => tx.updateLayer(gen.layerIds[i], patch)),
        moveLayer: (i, to) =>
          gen.store.transact("local", (tx) => tx.moveLayer(gen.layerIds[i], to)),
        compareWithReference() {
          const frame = renderer.readPixels();
          const c = renderer.camera;
          const d = dpr();
          const scene = engine.referenceSceneFor(
            gen.store,
            gen.patches,
            { w: frame.w, h: frame.h },
            { x: Math.round(c.tx * d), y: Math.round(c.ty * d) },
            d,
          );
          return engine.diffFrames(frame.data, engine.referenceFrame(scene));
        },
        compareZoomed(k) {
          const d = dpr();
          const ox = 20;
          const oy = 12;
          renderer.setCamera({ ...engine.IDENTITY_CAMERA, scale: k / d, tx: ox / d, ty: oy / d });
          const frame = renderer.readPixels();
          const m = gen.store.meta!;
          const ref = engine.referenceFrame(
            engine.referenceSceneFor(
              gen.store,
              gen.patches,
              { w: m.width, h: m.height },
              { x: 0, y: 0 },
              1,
            ),
          );
          const expected = new Uint8Array(frame.data.length);
          for (let y = 0; y < frame.h; y++) {
            for (let x = 0; x < frame.w; x++) {
              const cx = Math.floor((x - ox) / k);
              const cy = Math.floor((y - oy) / k);
              const o = (y * frame.w + x) * 4;
              if (cx < 0 || cy < 0 || cx >= m.width || cy >= m.height) continue; // pasteboard: 0
              expected.set(ref.subarray((cy * m.width + cx) * 4, (cy * m.width + cx) * 4 + 4), o);
            }
          }
          return engine.diffFrames(frame.data, expected);
        },
        meanColorDelta() {
          const frame = renderer.readPixels();
          const m = gen.store.meta!;
          const d = dpr();
          const ref = engine.referenceFrame(
            engine.referenceSceneFor(
              gen.store,
              gen.patches,
              { w: m.width, h: m.height },
              { x: 0, y: 0 },
              1,
            ),
          );
          const mean = (data: Uint8Array, w: number, inside: (x: number, y: number) => boolean) => {
            const sum = [0, 0, 0];
            let n = 0;
            for (let i = 0; i < data.length; i += 4) {
              const x = (i / 4) % w;
              const y = Math.floor(i / 4 / w);
              if (!inside(x, y)) continue;
              for (let k = 0; k < 3; k++) sum[k] += data[i + k];
              n++;
            }
            return sum.map((v) => v / n);
          };
          // Device-space artboard (no rotation in this check), shrunk 2 px to skip partial edges.
          const c = renderer.camera;
          const x0 = c.tx * d + 2;
          const y0 = c.ty * d + 2;
          const x1 = (c.tx + m.width * c.scale) * d - 2;
          const y1 = (c.ty + m.height * c.scale) * d - 2;
          const screen = mean(
            frame.data,
            frame.w,
            (x, y) => x >= x0 && x < x1 && y >= y0 && y < y1,
          );
          const reference = mean(ref, m.width, () => true);
          return {
            screen,
            reference,
            maxDelta: Math.max(...screen.map((v, i) => Math.abs(v - reference[i]))),
          };
        },
        snapshot() {
          snap = renderer.readPixels().data;
        },
        diffWithSnapshot() {
          return engine.diffFrames(renderer.readPixels().data, snap!, 0);
        },
        pixelAt(x, y) {
          const f = renderer.readPixels();
          const d = dpr();
          const i = (Math.floor(y * d) * f.w + Math.floor(x * d)) * 4;
          return Array.from(f.data.subarray(i, i + 4));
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
        async zoomPan(frames) {
          const v = renderer.viewport;
          const view = { w: v.cssW, h: v.cssH };
          const canvasSize = { w: gen.store.meta!.width, h: gen.store.meta!.height };
          const start = engine.fitCamera(view, canvasSize, 16);
          renderer.setCamera(start);
          await renderer.whenIdle();
          const intervals: number[] = [];
          const cpu: number[] = [];
          let last = performance.now();
          for (let i = 0; i < frames; i++) {
            // Zoom from fit to 400% and back, panning across the canvas meanwhile. Setting the
            // camera schedules the renderer's rAF first, so it draws before our callback runs.
            const t = i / frames;
            const zoom = start.scale * Math.pow(4 / start.scale, Math.sin(Math.PI * t));
            const cam = engine.zoomAt(start, { x: view.w / 2, y: view.h / 2 }, zoom);
            renderer.setCamera(
              engine.panBy(
                cam,
                Math.sin(t * 6.283) * view.w * 0.8,
                Math.cos(t * 6.283) * view.h * 0.4,
              ),
            );
            await new Promise((r) => requestAnimationFrame(r));
            const now = performance.now();
            if (i > 0) intervals.push(now - last);
            last = now;
            cpu.push(renderer.stats().lastFrameMs);
          }
          const summary = (xs: number[]) => ({
            p50: pct(xs, 0.5),
            p95: pct(xs, 0.95),
            max: Math.max(...xs),
          });
          return {
            frames,
            intervalMs: summary(intervals),
            cpuMs: summary(cpu),
            framesOver16_7ms: intervals.filter((x) => x > 16.7).length,
            stats: renderer.stats(),
          };
        },
        status: () => renderer.status,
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
      delete window.__DT_RENDER__;
    };
  }, []);

  return (
    <div className="mt-4">
      <p data-testid="render-status" data-state={state} className="text-sm text-dim">
        {state === "error"
          ? `Error: ${error}`
          : state === "ready"
            ? `Ready (${status})`
            : "Loading…"}
      </p>
      <canvas
        ref={canvasRef}
        data-testid="render-canvas"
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
