import { expect, test, type Page } from "@playwright/test";

/**
 * Phase 3 M2: renderer core on generated documents, in each Playwright browser build.
 * Correctness only (CPU reference comparisons, context loss, eviction). The zoom/pan timing
 * test records numbers for this machine; it is NOT the T2 sign-off (Perf §8.2).
 */
type Diff = { pixels: number; bad: number; maxDelta: number; firstBad: number };
const MAX_BAD = 0.001; // ≤ 0.1% of pixels may differ by more than 2/255 (Perf §8.6)

async function open(page: Page, query = "") {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`/dev/render${query}`);
  await expect(page.getByTestId("render-status")).toHaveAttribute("data-state", "ready", {
    timeout: 60_000,
  });
  return errors;
}

const api = <T>(page: Page, fn: string, ...args: unknown[]) =>
  page.evaluate(
    async ([f, a]) => {
      const r = window.__DT_RENDER__ as unknown as Record<string, (...x: unknown[]) => unknown>;
      return (await r[f as string](...(a as unknown[]))) as unknown;
    },
    [fn, args] as const,
  ) as Promise<T>;

const prop = <T>(page: Page, name: string) =>
  page.evaluate(
    (n) => (window.__DT_RENDER__ as unknown as Record<string, unknown>)[n],
    name,
  ) as Promise<T>;

function expectClose(d: Diff, label: string) {
  expect(d.bad / d.pixels, `${label}: ${JSON.stringify(d)}`).toBeLessThanOrEqual(MAX_BAD);
}

test("a static generated document renders like the CPU reference", async ({ page }) => {
  const errors = await open(page);
  expectClose(await api<Diff>(page, "compareWithReference"), "static");
  const stats = await api<{
    tilesResident: number;
    pendingOps: object;
    status: string;
    idle: boolean;
  }>(page, "stats");
  expect(stats.tilesResident).toBeGreaterThan(0);
  expect(stats.pendingOps).toEqual({});
  expect(stats.status).toBe("ready");
  expect(errors).toEqual([]);
});

test("transparent canvases show the checkerboard background", async ({ page }) => {
  const errors = await open(page, "?scene=transparent");
  expectClose(await api<Diff>(page, "compareWithReference"), "transparent");
  expect(errors).toEqual([]);
});

test("layer visibility, opacity, order and the active layer update the caches correctly", async ({
  page,
}) => {
  const errors = await open(page);
  await api(page, "setLayer", 0, { visible: false });
  expectClose(await api<Diff>(page, "compareWithReference"), "hidden bottom (below cache)");
  await api(page, "setLayer", 3, { opacity: 0.25 });
  expectClose(await api<Diff>(page, "compareWithReference"), "opacity top (above cache)");
  await api(page, "moveLayer", 3, 0);
  expectClose(await api<Diff>(page, "compareWithReference"), "reordered");
  for (const active of [null, 0, 3]) {
    await api(page, "setActive", active);
    expectClose(await api<Diff>(page, "compareWithReference"), `active ${active}`);
  }
  expect(errors).toEqual([]);
});

test("zoomed in (nearest) and zoomed out (mips) views are correct", async ({ page }) => {
  const errors = await open(page);
  for (const k of [4, 8]) expectClose(await api<Diff>(page, "compareZoomed", k), `zoom ${k}×`);
  await api(page, "fit");
  await api(page, "setCamera", { scale: 0.2, rotation: 0, tx: 40, ty: 30 });
  await api(page, "whenIdle");
  const mean = await api<{ maxDelta: number }>(page, "meanColorDelta");
  expect(mean.maxDelta, JSON.stringify(mean)).toBeLessThan(4);
  const stats = await api<{ mipsBuilt: number }>(page, "stats");
  expect(stats.mipsBuilt).toBeGreaterThan(0);
  // Rotated views render without errors and stay complete.
  await api(page, "setCamera", { rotation: 0.4 });
  await api(page, "whenIdle");
  expect(await api<string>(page, "status")).toBe("ready");
  expect(errors).toEqual([]);
});

test("a tiny GPU budget still renders identical pixels (eviction + rebuild from the document)", async ({
  page,
}) => {
  const errors = await open(page, "?budget=6");
  expectClose(await api<Diff>(page, "compareWithReference"), "budget 6");
  const s = await api<{ tilesResident: number; evictions: number }>(page, "stats");
  expect(s.tilesResident).toBeLessThanOrEqual(6);
  expect(s.evictions).toBeGreaterThan(0);
  expect(errors).toEqual([]);
});

test("a forced context loss restores identical pixels", async ({ page }) => {
  const errors = await open(page);
  await api(page, "snapshot");
  await api(page, "loseContext");
  expect(await api<string>(page, "status")).toBe("restoring");
  await api(page, "restoreContext");
  const d = await api<Diff>(page, "diffWithSnapshot");
  expect(d, JSON.stringify(d)).toMatchObject({ bad: 0, maxDelta: 0 });
  const s = await api<{ contextRestores: number; status: string }>(page, "stats");
  expect(s).toMatchObject({ contextRestores: 1, status: "ready" });
  expectClose(await api<Diff>(page, "compareWithReference"), "after restore");
  expect(errors).toEqual([]);
});

test.describe("HiDPI", () => {
  test.use({ deviceScaleFactor: 2 });
  test("the drawing buffer is the device-pixel size and renders correctly at DPR 2", async ({
    page,
  }) => {
    const errors = await open(page);
    const size = await page.evaluate(() => {
      const c = document.querySelector("[data-testid=render-canvas]") as HTMLCanvasElement;
      return { w: c.width, h: c.height, dpr: devicePixelRatio };
    });
    expect(size).toEqual({ w: 1520, h: 1120, dpr: 2 });
    expectClose(await api<Diff>(page, "compareWithReference"), "dpr 2");
    expect(errors).toEqual([]);
  });
});

test("zoom/pan timing on the 4096² × 10-layer scene (this machine only, not T2 sign-off)", async ({
  page,
  browserName,
}, info) => {
  test.setTimeout(180_000);
  const errors = await open(page, "?scene=perf");
  const scene = await prop<{ ops: number; budget: number }>(page, "scene");
  const r = await api<{
    frames: number;
    intervalMs: { p50: number; p95: number; max: number };
    cpuMs: { p50: number; p95: number; max: number };
    framesOver16_7ms: number;
    stats: {
      tilesResident: number;
      tileBudget: number;
      evictions: number;
      mipsBuilt: number;
      tilesRasterized: number;
    };
  }>(page, "zoomPan", 240);
  const gpu = await prop<{ renderer: string | null }>(page, "gpu");
  const report = {
    browser: browserName,
    project: info.project.name,
    gpu: gpu.renderer,
    scene,
    ...r,
  };
  console.log(`ZOOMPAN ${JSON.stringify(report)}`);
  await info.attach("zoompan.json", {
    body: JSON.stringify(report, null, 2),
    contentType: "application/json",
  });
  expect(r.frames).toBe(240);
  expect(r.stats.tilesResident).toBeLessThanOrEqual(r.stats.tileBudget);
  expect(errors).toEqual([]);
});
