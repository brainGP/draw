import { expect, test, type Page } from "@playwright/test";

/**
 * Phase 3 M4 (engine): eraser, layer blend modes, eyedropper, tiered undo/redo and the
 * progressive cache rebuild, in each Playwright browser build. Timings are for this
 * machine's headless browsers, not T2 sign-off.
 */
type Diff = { pixels: number; bad: number; maxDelta: number; firstBad: number };
const MAX_BAD = 0.001;

async function open(page: Page, query = "") {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`/dev/draw${query}`);
  await expect(page.getByTestId("draw-status")).toHaveAttribute("data-state", "ready", {
    timeout: 90_000,
  });
  return errors;
}

const api = <T>(page: Page, fn: string, ...args: unknown[]) =>
  page.evaluate(
    async ([f, a]) => {
      const r = window.__DT_DRAW__ as unknown as Record<string, (...x: unknown[]) => unknown>;
      return (await r[f as string](...(a as unknown[]))) as unknown;
    },
    [fn, args] as const,
  ) as Promise<T>;

type Pt = [number, number, number?];
const wave = (x0: number, y0: number, len: number, n: number, amp = 60, pressure = false): Pt[] =>
  Array.from({ length: n }, (_, i) => {
    const t = i / (n - 1);
    return [
      x0 + t * len,
      y0 + amp * Math.sin(t * Math.PI * 3),
      ...(pressure ? [0.15 + 0.8 * Math.sin(t * Math.PI) ** 2] : []),
    ] as Pt;
  });

const expectMatches = (d: Diff, label: string) => {
  expect(d.bad / d.pixels, `${label}: ${JSON.stringify(d)}`).toBeLessThanOrEqual(MAX_BAD);
};

test("eraser: live ≡ replay bit for bit, and matches the CPU reference", async ({ page }) => {
  const errors = await open(page);
  await api(page, "setBrush", "test", { size: 40, hardness: 0.8 });
  await api(page, "stroke", wave(40, 200, 800, 80, 80), { pointerType: "mouse" });
  await api(page, "setBrush", "soft", { eraser: true, size: 70 });
  await api(page, "stroke", wave(60, 220, 760, 70, 90, true), { pointerType: "pen" });
  await api(page, "setBrush", "test", { eraser: true, size: 30, hardness: 0.95 });
  await api(page, "stroke", wave(200, 80, 420, 50, 180), { pointerType: "mouse" });
  // Erasing the generated patch layer below is not possible from the top layer: the eraser
  // only removes coverage from the layer it's drawn on.
  const lr = await api<Diff>(page, "liveVsReplay");
  expect(lr.bad, JSON.stringify(lr)).toBe(0);
  expect(lr.maxDelta).toBe(0);
  expectMatches(await api<Diff>(page, "compareWithReference"), "eraser vs reference");
  expect(errors).toEqual([]);
});

test("lasso fill (filled polygon): live ≡ replay and matches the CPU reference", async ({
  page,
}) => {
  const errors = await open(page);
  await api(page, "setBrush", "test", { size: 30, hardness: 0.8 });
  await api(page, "stroke", wave(40, 200, 800, 80, 80), { pointerType: "mouse" });
  // A concave, self-intersecting, sub-pixel shape crossing tile borders, then a stroke over it.
  const star: number[] = [];
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2;
    const r = i % 2 ? 90.3 : 230.7;
    star.push(480.25 + Math.cos(a) * r, 300.5 + Math.sin(a) * r);
  }
  expect(await api(page, "lassoFill", star, 0x59acff)).toBe(true);
  expect(await api(page, "lassoFill", [100, 100, 700.5, 140, 120.25, 520], 0xff7040)).toBe(true);
  await api(page, "setBrush", "test", { eraser: true, size: 40, hardness: 0.9 });
  await api(page, "stroke", wave(300, 200, 700, 60, 60), { pointerType: "mouse" });
  const lr = await api<Diff>(page, "liveVsReplay");
  expect(lr.bad, JSON.stringify(lr)).toBe(0);
  expectMatches(await api<Diff>(page, "compareWithReference"), "lasso vs reference");
  expect(errors).toEqual([]);
});

test("layer blend modes (multiply, screen, add) above and below the active layer match the reference", async ({
  page,
}) => {
  const errors = await open(page);
  // Layer 1 (top) is active. Paint on it, then change both layers' blend modes.
  await api(page, "setBrush", "soft", { size: 120, opacity: 0.9, flow: 0.7 });
  await api(page, "setColor", 0xff3366);
  await api(page, "stroke", wave(60, 260, 760, 60, 120), { pointerType: "mouse" });
  for (const [bottom, top] of [
    ["multiply", "screen"],
    ["screen", "multiply"],
    ["add", "normal"],
    ["normal", "add"],
  ] as const) {
    await api(page, "setLayerProps", 0, { blend: bottom, opacity: 0.8 });
    await api(page, "setLayerProps", 1, { blend: top, opacity: 0.7 });
    // Both "top layer active" (above cache empty) and "bottom layer active" (top drawn above).
    for (const active of [1, 0]) {
      await api(page, "setLayer", active);
      await api(page, "whenIdle");
      expectMatches(
        await api<Diff>(page, "compareWithReference"),
        `bottom=${bottom} top=${top} active=${active}`,
      );
    }
  }
  expect(errors).toEqual([]);
});

test("eyedropper returns the composited color (within GPU rounding of the reference)", async ({
  page,
}) => {
  const errors = await open(page);
  await api(page, "setBrush", "test", { size: 60, hardness: 1, flow: 1, opacity: 1 });
  await api(page, "setColor", 0x2a9d8f);
  await api(
    page,
    "stroke",
    [
      [300, 300],
      [301, 300],
      [302, 300],
    ],
    { pointerType: "mouse" },
  );
  const channels = (c: number) => [(c >> 16) & 255, (c >> 8) & 255, c & 255];
  for (const [x, y] of [
    [301, 300],
    [120, 90],
    [700, 500],
  ]) {
    const got = await api<number | null>(page, "pickColor", x, y);
    const want = await api<number>(page, "referenceColor", x, y);
    expect(got).not.toBeNull();
    const d = channels(got!).map((v, i) => Math.abs(v - channels(want)[i]));
    expect(Math.max(...d), `at ${x},${y}: got ${got} want ${want}`).toBeLessThanOrEqual(2);
  }
  expect(await api(page, "pickColor", -50, -50)).toBeNull();
  expect(errors).toEqual([]);
});

test("undo/redo rebuild only the stroke's tiles: latest ≤ 30 ms; with 2,000 ops in the layer ≤ 150 ms", async ({
  page,
  browserName,
}, testInfo) => {
  test.setTimeout(240_000);
  const errors = await open(page);
  const gpu = await page.evaluate(() => window.__DT_DRAW__!.gpu.renderer ?? "");
  const software = /swiftshader|llvmpipe|software/i.test(gpu);
  await api(page, "setBrush", "test", { size: 30 });
  await api(page, "stroke", wave(100, 200, 600, 60, 60), { pointerType: "mouse" });
  const latest = await api<number>(page, "timeUndo");
  const latestProfile = await api(page, "undoProfile");
  const redo = await api<number>(page, "timeUndo", true);
  const lr = await api<Diff>(page, "liveVsReplay");
  expect(lr.bad, "redo result ≡ replay").toBe(0);

  // Plan §5 M4: 2,000 ops in the layer, spread over the canvas (~130 per tile), then
  // undo/redo of a stroke on top: the touched tiles replay every stroke beneath them.
  await api(page, "setBrush", "test", { size: 12, smoothing: 0 });
  await api(page, "bulkStrokes", 2000, [20, 20, 860, 600]);
  await api(page, "whenIdle");
  await api(page, "setBrush", "test", { size: 40 });
  await api(page, "stroke", wave(280, 320, 240, 30, 40), { pointerType: "mouse" });
  const deep = await api<number>(page, "timeUndo");
  const deepProfile = await api(page, "undoProfile");
  const deepRedo = await api<number>(page, "timeUndo", true);
  expect((await api<Diff>(page, "liveVsReplay")).bad, "after undo/redo ≡ replay").toBe(0);

  // Worst case, recorded only: 2,000 more strokes stacked in one small area.
  await api(page, "setBrush", "test", { size: 12, smoothing: 0 });
  await api(page, "bulkStrokes", 2000, [300, 250, 200, 150]);
  await api(page, "whenIdle");
  await api(page, "setBrush", "test", { size: 40 });
  await api(page, "stroke", wave(280, 320, 240, 30, 40), { pointerType: "mouse" });
  const stacked = await api<number>(page, "timeUndo");
  expect((await api<Diff>(page, "liveVsReplay")).bad, "after stacked undo ≡ replay").toBe(0);

  const line = {
    gpu,
    latestMs: latest,
    latestProfile,
    redoMs: redo,
    undo2kMs: deep,
    deepProfile,
    redo2kMs: deepRedo,
    stacked4kMs: stacked,
  };
  console.log(`[${browserName}] undo timings ${JSON.stringify(line)}`);
  testInfo.annotations.push({ type: "undo", description: JSON.stringify(line) });
  if (software) {
    console.log(`[${browserName}] software GL: timings recorded, not asserted`);
  } else {
    expect(latest).toBeLessThanOrEqual(30);
    expect(deep).toBeLessThanOrEqual(150);
  }
  expect(errors).toEqual([]);
});

test("zoomed out past the tile budget (4096², 20 layers): the renderer settles (M2 livelock fixed)", async ({
  page,
  browserName,
}) => {
  test.setTimeout(240_000);
  const errors = await open(page, "?scene=perf");
  const r = await api<{
    ms: number;
    idle: boolean;
    stats: { evictions: number; tileBudget: number };
  }>(page, "fitAndSettle", 120_000);
  console.log(
    `[${browserName}] fit settle ${JSON.stringify({ ms: Math.round(r.ms), idle: r.idle, evictions: r.stats.evictions, budget: r.stats.tileBudget })}`,
  );
  expect(r.idle).toBe(true);
  // The settled (progressively built) frame equals a frame rebuilt from scratch. The CPU
  // reference only models pixel-aligned 1:1 views, so it isn't used at fit zoom.
  const d = await api<Diff>(page, "liveVsReplay");
  expect(d.bad, JSON.stringify(d)).toBe(0);
  expect(errors).toEqual([]);
});

test("thumbnail snapshot renders the whole canvas and restores the view", async ({ page }) => {
  const errors = await open(page);
  const before = await api<Diff>(page, "compareWithReference");
  const snap = await api<{ w: number; h: number; sum: number }>(page, "snapshot", 256);
  expect(snap.w).toBe(256);
  expect(snap.h).toBe(Math.floor(640 * (256 / 900)));
  expect(snap.sum).toBeGreaterThan(0);
  const after = await api<Diff>(page, "compareWithReference");
  expectMatches(after, "view restored after snapshot");
  expect(after.bad).toBe(before.bad);
  expect(errors).toEqual([]);
});
