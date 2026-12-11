import { expect, test } from "@playwright/test";

/** Per-channel GPU readback tolerance (docs/RENDERING_PERFORMANCE.md: 2/255). */
function expectPixel(actual: number[], expected: number[]) {
  expect(actual).toHaveLength(4);
  actual.forEach((v, i) =>
    expect(Math.abs(v - expected[i]), `channel ${i}: ${actual} vs ${expected}`).toBeLessThanOrEqual(
      2,
    ),
  );
}

/**
 * Phase 3 M0 spikes: WebGL2 in the headless browser, the shader string pipeline, and
 * Turbopack's bundling of the engine's module worker, all against the production build.
 * These check correctness only; they say nothing about real-device performance.
 */
type Report = {
  frame: {
    clear: { expected: number[]; actual: number[] };
    shader: { expected: number[]; actual: number[] } | null;
    shaderError: string | null;
    glError: number;
  } | null;
  frameError: string | null;
  caps: {
    gpu: { webgl2: boolean; maxTextureSize: number; renderer: string | null };
    pen: { seen: boolean; pressure: string; tilt: string };
    worker: {
      workerLoaded: boolean;
      webgl2InWorker: boolean;
      clearReadback: number[] | null;
      error: string | null;
    };
  };
};

async function loadReport(page: import("@playwright/test").Page): Promise<Report> {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/dev/caps");
  await expect(page.getByTestId("probe-status")).toHaveAttribute("data-state", "done", {
    timeout: 20_000,
  });
  expect(errors).toEqual([]);
  return (await page.evaluate(
    () => (window as unknown as { __DT_CAPS__: unknown }).__DT_CAPS__,
  )) as Report;
}

test("renders a clear-color frame with WebGL2 and reads it back", async ({ page }) => {
  const r = await loadReport(page);
  expect(r.caps.gpu.webgl2).toBe(true);
  expect(r.frame).not.toBeNull();
  expectPixel(r.frame!.clear.actual, r.frame!.clear.expected);
  expect(r.frame!.glError).toBe(0);
});

test("shader string pipeline compiles and draws", async ({ page }) => {
  const r = await loadReport(page);
  expect(r.frame!.shaderError).toBeNull();
  expectPixel(r.frame!.shader!.actual, r.frame!.shader!.expected);
});

test("module worker is bundled and loads", async ({ page }) => {
  const r = await loadReport(page);
  expect(r.caps.worker.error ?? "").not.toMatch(/no answer|failed to start|worker error/);
  expect(r.caps.worker.workerLoaded).toBe(true);
});

test("pen capabilities are never assumed", async ({ page }) => {
  const r = await loadReport(page);
  expect(r.caps.pen).toMatchObject({ seen: false, pressure: "unknown", tilt: "unknown" });
});

test("prints the capability report for this machine", async ({ page }, info) => {
  const r = await loadReport(page);
  await info.attach("caps.json", {
    body: JSON.stringify(r, null, 2),
    contentType: "application/json",
  });
  console.log(`CAPS ${JSON.stringify({ gpu: r.caps.gpu, worker: r.caps.worker })}`);
});
