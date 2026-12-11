import type { WorkerWebGLCaps } from "../caps/types";
import type { ProbeResponse } from "./protocol";

export type WorkerLike = Pick<Worker, "postMessage" | "terminate"> & {
  onmessage: ((e: MessageEvent) => void) | null;
  onerror: ((e: ErrorEvent) => void) | null;
};

/**
 * Creates the probe worker. The `new Worker(new URL(..., import.meta.url), { type: "module" })`
 * form is the one bundlers (Turbopack, webpack, Vite) recognise statically; it must stay
 * literal. Module workers from same-origin URLs only, no `blob:` workers (review F14).
 */
export function createProbeWorker(): WorkerLike {
  return new Worker(new URL("./probe.worker.ts", import.meta.url), { type: "module" });
}

/** Runs the worker probe with a timeout. Never throws: failures are reported in the result. */
export function probeWorkerWebGL(
  options: { createWorker?: () => WorkerLike; timeoutMs?: number } = {},
): Promise<WorkerWebGLCaps> {
  const { createWorker = createProbeWorker, timeoutMs = 5000 } = options;
  const fail = (error: string, workerLoaded = false): WorkerWebGLCaps => ({
    workerLoaded,
    webgl2InWorker: false,
    clearReadback: null,
    error,
  });

  if (typeof Worker === "undefined" && !options.createWorker) {
    return Promise.resolve(fail("Worker unavailable"));
  }

  return new Promise((resolve) => {
    let worker: WorkerLike;
    try {
      worker = createWorker();
    } catch (err) {
      resolve(fail(`worker failed to start: ${String(err)}`));
      return;
    }
    const done = (result: WorkerWebGLCaps) => {
      clearTimeout(timer);
      worker.terminate();
      resolve(result);
    };
    const timer = setTimeout(() => done(fail(`no answer within ${timeoutMs} ms`)), timeoutMs);
    worker.onerror = (e) => done(fail(`worker error: ${e.message || "unknown"}`));
    worker.onmessage = (e: MessageEvent<ProbeResponse>) => {
      if (e.data?.type !== "probe-result") return;
      done({
        workerLoaded: true,
        webgl2InWorker: e.data.webgl2,
        clearReadback: e.data.clearReadback,
        error: e.data.error,
      });
    };
    worker.postMessage({ type: "probe" });
  });
}
