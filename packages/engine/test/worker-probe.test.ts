import { describe, expect, it, vi } from "vitest";
import { probeWorkerWebGL, type WorkerLike } from "../src/host/worker-probe";

function fakeWorker(behaviour: (w: WorkerLike) => void) {
  const w: WorkerLike & { terminated: boolean } = {
    onmessage: null,
    onerror: null,
    terminated: false,
    postMessage: () => behaviour(w),
    terminate() {
      w.terminated = true;
    },
  };
  return w;
}

describe("worker probe", () => {
  it("reports a loaded worker and its in-worker WebGL2 result", async () => {
    const w = fakeWorker((w) =>
      queueMicrotask(() =>
        w.onmessage?.({
          data: {
            type: "probe-result",
            webgl2: true,
            clearReadback: [1, 2, 3, 255],
            shaderReadback: null,
            error: null,
          },
        } as MessageEvent),
      ),
    );
    await expect(probeWorkerWebGL({ createWorker: () => w })).resolves.toEqual({
      workerLoaded: true,
      webgl2InWorker: true,
      clearReadback: [1, 2, 3, 255],
      error: null,
    });
    expect(w.terminated).toBe(true);
  });

  it("keeps workerLoaded true when the worker runs but has no WebGL2", async () => {
    const w = fakeWorker((w) =>
      queueMicrotask(() =>
        w.onmessage?.({
          data: {
            type: "probe-result",
            webgl2: false,
            clearReadback: null,
            shaderReadback: null,
            error: "OffscreenCanvas unavailable in worker",
          },
        } as MessageEvent),
      ),
    );
    const r = await probeWorkerWebGL({ createWorker: () => w });
    expect(r).toMatchObject({
      workerLoaded: true,
      webgl2InWorker: false,
      error: "OffscreenCanvas unavailable in worker",
    });
  });

  it("reports a worker that fails to load", async () => {
    const w = fakeWorker((w) =>
      queueMicrotask(() => w.onerror?.({ message: "404" } as ErrorEvent)),
    );
    const r = await probeWorkerWebGL({ createWorker: () => w });
    expect(r).toMatchObject({ workerLoaded: false, webgl2InWorker: false });
    expect(r.error).toContain("404");
    expect(w.terminated).toBe(true);
  });

  it("times out a silent worker and terminates it", async () => {
    vi.useFakeTimers();
    try {
      const w = fakeWorker(() => {});
      const p = probeWorkerWebGL({ createWorker: () => w, timeoutMs: 100 });
      await vi.advanceTimersByTimeAsync(100);
      await expect(p).resolves.toMatchObject({
        workerLoaded: false,
        error: "no answer within 100 ms",
      });
      expect(w.terminated).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports a constructor failure instead of throwing", async () => {
    const r = await probeWorkerWebGL({
      createWorker: () => {
        throw new Error("blocked by CSP");
      },
    });
    expect(r.workerLoaded).toBe(false);
    expect(r.error).toContain("blocked by CSP");
  });

  it("ignores unrelated messages", async () => {
    vi.useFakeTimers();
    try {
      const w = fakeWorker((w) =>
        queueMicrotask(() => w.onmessage?.({ data: { type: "other" } } as MessageEvent)),
      );
      const p = probeWorkerWebGL({ createWorker: () => w, timeoutMs: 50 });
      await vi.advanceTimersByTimeAsync(50);
      await expect(p).resolves.toMatchObject({ workerLoaded: false });
    } finally {
      vi.useRealTimers();
    }
  });
});
