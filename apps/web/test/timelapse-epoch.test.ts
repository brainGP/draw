import { afterEach, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { currentCanvasEpoch } from "@/lib/drawing/canvas-identity";
import { makeTimelapse } from "@/lib/drawing/timelapse";

afterEach(() => vi.unstubAllGlobals());

it("resolves timelapse generation before the pull instead of guessing epoch zero", async () => {
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/projects/p") return Response.json({ project: { id: "p", canvasEpoch: 3 } });
    expect(url).toBe("/api/projects/p/sync");
    expect(new Headers(init?.headers).get("X-Canvas-Epoch")).toBe("3");
    return new Response(Y.mergeUpdates([]) as BodyInit, { headers: { "X-Canvas-Epoch": "3" } });
  });
  vi.stubGlobal("fetch", fetchImpl);
  // Stop before encoder/renderer creation with an intentionally empty server document.
  await expect(makeTimelapse({ canvasId: "p", artists: [] })).rejects.toThrow("couldn't be loaded");
  expect(fetchImpl).toHaveBeenCalledTimes(2);
});

it("rejects a checkpoint race before timelapse can use another epoch's bytes", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) =>
      url.endsWith("/sync")
        ? new Response(Y.mergeUpdates([]) as BodyInit, { headers: { "X-Canvas-Epoch": "4" } })
        : Response.json({ project: { id: "p", canvasEpoch: 3 } }),
    ),
  );
  await expect(makeTimelapse({ canvasId: "p", artists: [] })).rejects.toMatchObject({
    code: "CANVAS_EPOCH_CHANGED",
  });
});

it("requires the requested identity and a safe generation, allowing legacy missing epoch", async () => {
  for (const project of [
    { id: "other", canvasEpoch: 0 },
    { id: "p", canvasEpoch: -1 },
    { id: "p", canvasEpoch: "1" },
  ]) {
    vi.stubGlobal("fetch", async () => Response.json({ project }));
    await expect(currentCanvasEpoch("p")).rejects.toThrow(/Invalid canvas identity/);
  }
  vi.stubGlobal("fetch", async () => Response.json({ project: { id: "p" } }));
  expect(await currentCanvasEpoch("p")).toBe(0);
});
