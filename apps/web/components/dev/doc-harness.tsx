"use client";

import { useEffect, useState } from "react";
import type * as Engine from "@drawtogether/engine";
import {
  createDrawingStartedNotifier,
  syncDrawingStarted,
  type DrawingStartedNotifier,
} from "@/lib/drawing/drawing-started";
import { SAVE_STATUS_LABEL, SAVED_LOCALLY_HINT } from "@/lib/drawing/save-status";
import { projectsApi } from "@/lib/projects/client";

/**
 * Test driver for the M1 document layer. `?doc=<id>` opens a local-only document;
 * `?project=<id>` opens the document for a real project (canvas settings from the API) and
 * wires the F8 drawing-started notification. Exposes a small API on window for Playwright.
 */
type HarnessApi = {
  ready: true;
  loadResult: Engine.LoadResult;
  addStroke(seed: number, opts?: { pressure?: boolean }): Promise<string>;
  undo(): boolean;
  flush(): Promise<boolean>;
  status(): Engine.LocalSaveStatus;
  state(): unknown;
  putBlob(bytes: number[]): Promise<string>;
  getBlob(hash: string): Promise<number[] | null>;
  notifier(): string | null;
  destroy(): Promise<void>;
};

declare global {
  interface Window {
    __DT_DOC__?: HarnessApi;
  }
}

const toB64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));

export function DocHarness() {
  const [status, setStatus] = useState<Engine.LocalSaveStatus>("loading");
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string>("");

  useEffect(() => {
    let disposed = false;
    const cleanups: (() => void)[] = [];
    (async () => {
      const params = new URLSearchParams(location.search);
      const projectId = params.get("project");
      const docId = projectId ?? params.get("doc") ?? "harness";
      const engine = await import("@drawtogether/engine");
      const project = projectId ? (await projectsApi.get(projectId)).project : null;

      const store = engine.createDocStore();
      const persistence = new engine.LocalPersistence(store.doc, docId);
      cleanups.push(persistence.onStatus(setStatus));
      const loadResult = await persistence.loaded;
      setStatus(persistence.status);
      if (disposed) return;

      store.initialize(
        {
          width: project?.canvasWidth ?? 1024,
          height: project?.canvasHeight ?? 768,
          background: {
            color: parseInt((project?.backgroundColor ?? "#ffffff").slice(1), 16),
            transparent: project?.backgroundTransparent ?? false,
          },
          createdAt: Date.now(),
        },
        { name: "Layer 1", createdBy: "harness" },
      );

      let notifier: DrawingStartedNotifier | null = null;
      if (project) {
        notifier = createDrawingStartedNotifier({
          alreadyStarted: project.drawingStartedAt !== null,
          send: () => projectsApi.markDrawingStarted(project.id),
          onStarted: (at) => setInfo(`Server recorded drawing started at ${at}`),
        });
        cleanups.push(() => notifier!.dispose());
        cleanups.push(
          syncDrawingStarted(persistence, store, notifier, { canEdit: project.role !== "viewer" }),
        );
      }

      const brush = await engine.prepareBrush({
        v: 1,
        tip: { shape: "round", roundness: 1, angle: 0 },
        size: 12,
        minSize: 0.2,
        hardness: 0.8,
        opacity: 1,
        flow: 0.9,
        spacing: 0.1,
        accumulate: "over",
        dynamics: {
          pressure: { size: true, opacity: false, flow: false, curve: [0.25, 0.25, 0.75, 0.75] },
          tilt: { size: 0, angle: false },
          rotation: "fixed",
          jitter: { size: 0, angle: 0, scatter: 0, opacity: 0 },
        },
        smoothing: 0.3,
        stabilization: 0,
        stabilizerMode: "lazy",
        eraser: false,
      });
      const blobs = new engine.IndexedDbBlobStore();
      cleanups.push(() => blobs.close());

      window.__DT_DOC__ = {
        ready: true,
        loadResult,
        async addStroke(seed, { pressure = true } = {}) {
          const rnd = engine.mulberry32(seed);
          const samples = Array.from({ length: 40 }, (_, i) => ({
            x: 100 + i * 4 + rnd(),
            y: 200 + Math.sin(i / 5) * 30,
            ...(pressure ? { pressure: 0.3 + 0.5 * rnd() } : {}),
          }));
          const id = engine.newId();
          store.transact("local", (tx) =>
            tx.addOp(
              engine.DEFAULT_LAYER_ID,
              {
                v: 1,
                id,
                k: "stroke",
                by: "harness",
                t: Date.now(),
                bbox: [90, 160, 180, 80],
                brush: brush.hash,
                color: 0x223344,
                seed,
                samples: engine.encodeSamples(samples, { pressure }),
              },
              { brush },
            ),
          );
          return id;
        },
        undo: () => store.undo(),
        flush: () => persistence.flush(),
        status: () => persistence.status,
        state: () => ({
          meta: store.meta,
          layers: store.layers(),
          ops: store.layerIds().map((l) =>
            store.ops(l).map((o) => {
              const r = o as Record<string, unknown>;
              return {
                ...r,
                samples: r.samples instanceof Uint8Array ? toB64(r.samples) : r.samples,
              };
            }),
          ),
          brushes: store.brushCount(),
          canUndo: store.canUndo(),
          hasArtwork: store.hasArtwork(),
          audit: store.audit(),
        }),
        async putBlob(bytes) {
          const { hash, ref } = await blobs.put(new Uint8Array(bytes), "patch");
          store.transact("local", (tx) => tx.putBlobRef(hash, ref));
          return hash;
        },
        async getBlob(hash) {
          const b = await blobs.get(hash);
          return b ? Array.from(b) : null;
        },
        notifier: () => notifier?.state ?? null,
        async destroy() {
          cleanups.forEach((c) => c());
          await persistence.destroy();
        },
      };
      cleanups.push(() => void persistence.destroy());
    })().catch((err) => setError(String(err)));
    return () => {
      disposed = true;
      cleanups.forEach((c) => c());
    };
  }, []);

  return (
    <section className="mt-6 space-y-2 text-sm">
      <p
        data-testid="save-status"
        data-status={status}
        title={status === "saved" ? SAVED_LOCALLY_HINT : undefined}
      >
        {SAVE_STATUS_LABEL[status]}
      </p>
      {info && <p data-testid="harness-info">{info}</p>}
      {error && (
        <p data-testid="harness-error" className="text-danger">
          {error}
        </p>
      )}
    </section>
  );
}
