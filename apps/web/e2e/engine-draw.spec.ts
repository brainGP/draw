import { expect, test, type Page } from "@playwright/test";

/**
 * Phase 3 M3: input → stroke → dabs, in each Playwright browser build.
 *
 * - live ≡ replay: the frame showing live-merged strokes must equal, bit for bit, the same frame
 *   after every tile is rebuilt from the document.
 * - Strokes also match the CPU reference within GPU rounding (Perf §8.6).
 * - Mouse input uses the browser's real input pipeline (Playwright mouse). Pen input is
 *   SYNTHETIC: PointerEvents constructed in the page everywhere, plus Chromium's DevTools input
 *   with pointerType "pen". No real pen hardware is involved.
 * - Drawing frame times are recorded for this machine's browsers; not T2 sign-off (Perf §8.2).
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

const prop = <T>(page: Page, name: string) =>
  page.evaluate(
    (n) => (window.__DT_DRAW__ as unknown as Record<string, unknown>)[n],
    name,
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

type Stats = {
  tilesRasterized: number;
  pendingOps: Record<string, number>;
  badStrokes: number;
  liveStrokeTiles: number;
  strokeFormat: string;
  dabsDrawn: number;
  status: string;
};

test("live ≡ replay: strokes merged live equal a full rebuild from the document, bit for bit", async ({
  page,
}) => {
  const errors = await open(page);
  // Several brushes, overlapping each other and the generated patch layers, crossing tile
  // edges (256 px) in both directions; synthetic pen with pressure and tilt, and mouse.
  const plan: [string, Pt[], Record<string, unknown>][] = [
    ["test", wave(40, 120, 800, 90, 70, true), { pointerType: "pen", tiltX: 20, tiltY: -10 }],
    ["soft", wave(60, 300, 760, 60), { pointerType: "mouse" }],
    ["jitter", wave(100, 450, 700, 70, 40, true), { pointerType: "pen" }],
    ["flat", wave(240, 80, 420, 50, 200), { pointerType: "mouse" }],
    ["max", wave(30, 500, 820, 80, 90, true), { pointerType: "pen" }],
    ["airbrush", wave(500, 200, 150, 40, 30, true), { pointerType: "pen", perFrame: 1 }],
  ];
  for (const [brush, pts, opts] of plan) {
    await api(page, "setBrush", brush);
    await api(page, "stroke", pts, opts);
  }
  expect(await api<number>(page, "strokeOps")).toBe(plan.length);
  const stats = await api<Stats>(page, "stats");
  expect(stats.pendingOps).toEqual({});
  expect(stats.badStrokes).toBe(0);
  expect(stats.liveStrokeTiles).toBe(0);
  const d = await api<Diff & { rasterizedBefore: number; rasterizedAfter: number }>(
    page,
    "liveVsReplay",
  );
  // The live frame came from merged tiles (a rebuild had to rasterize them again)…
  expect(d.rasterizedAfter).toBeGreaterThan(d.rasterizedBefore);
  // …and is identical to the replayed one.
  expect(d, JSON.stringify(d)).toMatchObject({ bad: 0, maxDelta: 0 });
  // Against the CPU reference: GPU rounding only.
  const ref = await api<Diff>(page, "compareWithReference");
  expect(ref.bad / ref.pixels, JSON.stringify(ref)).toBeLessThanOrEqual(MAX_BAD);
  console.log(
    `[${test.info().project.name}] stroke buffer ${stats.strokeFormat}; reference ${JSON.stringify(ref)}`,
  );
  expect(errors).toEqual([]);
});

test("RGBA8 + dither stroke-buffer fallback: live ≡ replay and within rounding of the reference", async ({
  page,
}) => {
  const errors = await open(page, "?stroke8=1");
  for (const [brush, pts, opts] of [
    ["soft", wave(60, 300, 760, 60), { pointerType: "mouse" }],
    ["test", wave(40, 120, 800, 90, 70, true), { pointerType: "pen" }],
    ["airbrush", wave(400, 400, 200, 40, 30, true), { pointerType: "pen", perFrame: 1 }],
  ] as const) {
    await api(page, "setBrush", brush);
    await api(page, "stroke", pts, opts);
  }
  const stats = await api<Stats>(page, "stats");
  expect(stats.strokeFormat).toBe("rgba8");
  expect((await api<Diff>(page, "liveVsReplay")).bad).toBe(0);
  const ref = await api<Diff>(page, "compareWithReference");
  console.log(
    `[${test.info().project.name}] rgba8 stroke buffer vs reference ${JSON.stringify(ref)}`,
  );
  expect(ref.bad / ref.pixels, JSON.stringify(ref)).toBeLessThanOrEqual(MAX_BAD);
  expect(errors).toEqual([]);
});

test("paper grain (pencils): live ≡ replay and matches the CPU reference, big and thin", async ({
  page,
}) => {
  for (const query of ["", "?stroke8=1"]) {
    const errors = await open(page, query);
    const grain = { textureId: "paper", scale: 1.4, depth: 0.7 };
    await api(page, "setBrush", "test", { size: 160, hardness: 0.6, grain });
    await api(page, "stroke", wave(60, 260, 760, 80, 60, true), { pointerType: "pen" });
    await api(page, "setBrush", "test", { size: 3, grain: { ...grain, depth: 0.85 } });
    await api(page, "stroke", wave(40, 520, 800, 90, 30, true), { pointerType: "pen" });
    await api(page, "setBrush", "soft", { size: 40, grain: { ...grain, scale: 1.9 } });
    await api(page, "stroke", wave(100, 120, 700, 60, 50), { pointerType: "mouse" });
    const lr = await api<Diff>(page, "liveVsReplay");
    expect(lr, `${query} ${JSON.stringify(lr)}`).toMatchObject({ bad: 0, maxDelta: 0 });
    const ref = await api<Diff>(page, "compareWithReference");
    console.log(`[${test.info().project.name}] grain${query} vs reference ${JSON.stringify(ref)}`);
    expect(ref.bad / ref.pixels, JSON.stringify(ref)).toBeLessThanOrEqual(MAX_BAD);
    expect(errors).toEqual([]);
  }
});

test("dab generation is identical in every browser (same hashes as the Node golden run)", async ({
  page,
}) => {
  await open(page);
  const hashes = await api<string[]>(page, "dabHashes");
  // The same code and input as the Node golden run; a browser whose float math differed
  // would produce different dabs (and so different pixels on replay).
  expect(hashes).toEqual(NODE_DAB_HASHES);
});

test("mouse drawing through the browser's input pipeline commits a stroke without pressure", async ({
  page,
}) => {
  const errors = await open(page);
  const start = await api<{ x: number; y: number }>(page, "toClient", 100, 200);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  for (let i = 1; i <= 30; i++)
    await page.mouse.move(start.x + i * 15, start.y + Math.sin(i / 4) * 40);
  await page.mouse.up();
  await api(page, "whenIdle");
  expect(await api<number>(page, "strokeOps")).toBe(1);
  expect(await api(page, "lastOpChannels")).toEqual({
    pressure: false,
    tilt: false,
    twist: false,
    time: true,
  });
  expect((await api<Diff>(page, "liveVsReplay")).bad).toBe(0);
  // Undo removes it (one stroke = one undo step) and the canvas rebuilds without it.
  expect(await api<boolean>(page, "undo")).toBe(true);
  expect(await api<number>(page, "strokeOps")).toBe(0);
  const ref = await api<Diff>(page, "compareWithReference");
  expect(ref.bad / ref.pixels).toBeLessThanOrEqual(MAX_BAD);
  expect(errors).toEqual([]);
});

test("synthetic pen: real pressure is recorded; constant 0.5 is classified binary with a notice", async ({
  page,
}) => {
  await open(page);
  await api(page, "stroke", wave(50, 150, 600, 40, 30, true), { pointerType: "pen", tiltX: 15 });
  expect(await api(page, "pen")).toMatchObject({ seen: true, pressure: "real", tilt: "real" });
  expect(await api(page, "lastOpChannels")).toMatchObject({ pressure: true, tilt: true });
  await expect(page.getByTestId("pen-pressure")).toHaveAttribute("data-pressure", "real");

  // A fresh page (new session) with a pen that only ever reports 0.5.
  await open(page);
  const flat = wave(50, 150, 600, 40).map(([x, y]) => [x, y, 0.5] as Pt);
  await api(page, "stroke", flat, { pointerType: "pen" });
  expect(await api(page, "pen")).toMatchObject({ pressure: "binary" });
  expect(await api<string[]>(page, "penEvents")).toEqual(["pressure-binary"]);
  // The held-back first stroke was committed without a pressure channel: constant pressure.
  expect(await api(page, "lastOpChannels")).toMatchObject({ pressure: false });
  await expect(page.getByTestId("pen-notice")).toContainText("Pen pressure unavailable");
  await expect(page.getByTestId("pen-pressure")).toHaveAttribute("data-pressure", "binary");
  await api(page, "stroke", flat, { pointerType: "pen" });
  expect(await api<string[]>(page, "penEvents")).toEqual(["pressure-binary"]); // once only
});

test("pointercancel discards the stroke: nothing is committed or left on the canvas", async ({
  page,
}) => {
  await open(page);
  const before = await api<Diff>(page, "compareWithReference");
  await api(page, "stroke", wave(50, 150, 600, 40, 30, true), { pointerType: "pen", cancel: true });
  expect(await api<number>(page, "strokeOps")).toBe(0);
  const s = await api<Stats>(page, "stats");
  expect(s.liveStrokeTiles).toBe(0);
  const after = await api<Diff>(page, "compareWithReference");
  expect(after.bad).toBe(before.bad);
});

test("context loss mid-stroke: the live stroke is redrawn and commits like replay", async ({
  page,
}) => {
  await open(page);
  // Start a stroke, lose and restore the context, then finish it.
  await page.evaluate(async () => {
    const api = window.__DT_DRAW__!;
    const c = document.querySelector<HTMLCanvasElement>("[data-testid=draw-canvas]")!;
    const at = (x: number, y: number) => api.toClient(x, y);
    const ev = (type: string, x: number, y: number, buttons: number) => {
      const p = at(x, y);
      c.dispatchEvent(
        new PointerEvent(type, {
          pointerId: 900,
          pointerType: "mouse",
          isPrimary: true,
          clientX: p.x,
          clientY: p.y,
          buttons,
          button: type === "pointermove" ? -1 : 0,
          bubbles: true,
        }),
      );
    };
    ev("pointerdown", 100, 100, 1);
    for (let i = 1; i < 30; i++) ev("pointermove", 100 + i * 10, 100 + i * 5, 1);
    await new Promise((r) => requestAnimationFrame(r));
    await api.loseContext();
    await api.restoreContext();
    for (let i = 30; i < 60; i++) ev("pointermove", 100 + i * 10, 100 + (60 - i) * 5, 1);
    await new Promise((r) => requestAnimationFrame(r));
    ev("pointerup", 690, 105, 0);
    await api.whenIdle();
  });
  expect(await api<number>(page, "strokeOps")).toBe(1);
  expect((await api<Diff>(page, "liveVsReplay")).bad).toBe(0);
  const ref = await api<Diff>(page, "compareWithReference");
  expect(ref.bad / ref.pixels).toBeLessThanOrEqual(MAX_BAD);
});

test("lazy stabilizer strokes and long strokes replay exactly", async ({ page }) => {
  await open(page);
  await api(page, "setBrush", "stabilized");
  await api(page, "stroke", wave(50, 300, 800, 200, 120), { pointerType: "mouse", perFrame: 8 });
  const long: Pt[] = Array.from({ length: 1500 }, (_, i) => [
    60 + (i % 300) * 2.6,
    40 + Math.floor(i / 300) * 120 + 40 * Math.sin(i / 9),
    0.3 + 0.5 * Math.abs(Math.sin(i / 50)),
  ]);
  await api(page, "setBrush", "test");
  await api(page, "stroke", long, { pointerType: "pen", perFrame: 25 });
  expect(await api<number>(page, "strokeOps")).toBe(2);
  expect((await api<Diff>(page, "liveVsReplay")).bad).toBe(0);
});

test("drawing frame times (P2 scene: 4096², 20 layers, 200 px brush) — recorded, not T2 sign-off", async ({
  page,
}, info) => {
  test.setTimeout(240_000);
  await open(page, "?scene=perf");
  const scene = await prop<{ width: number; layers: number }>(page, "scene");
  expect(scene).toMatchObject({ width: 4096, layers: 20 });
  // 100% zoom only: zoomed out to fit, this scene's visible tiles (20 layers × 256) exceed the
  // T2 tile budget and the M2 cache rebuild never converges (recorded as an M2 finding in
  // docs/perf/M3_RESULTS.md; not an M3 change).
  const gpu = await prop<{ renderer: string | null }>(page, "gpu");
  console.log(`[${info.project.name}] GPU: ${gpu.renderer}`);
  for (const zoom of ["100"] as const) {
    const r = await api<{
      frames: number;
      events: number;
      intervalMs: { p50: number; p95: number; p99: number; max: number };
      cpuMs: { p50: number; p95: number; p99: number; max: number };
      framesOver16_7ms: number;
      framesOver25ms: number;
      commitMs: number;
      stats: Stats;
    }>(page, "drawPerf", 240, { zoom });
    console.log(
      `[${info.project.name}] P2 zoom=${zoom}: ${JSON.stringify({ ...r, stats: undefined })}`,
    );
    console.log(
      `[${info.project.name}] stroke buffer ${r.stats.strokeFormat}, dabs drawn ${r.stats.dabsDrawn}`,
    );
    expect(r.frames).toBe(240);
    expect(r.stats.badStrokes).toBe(0);
  }
  expect((await api<Diff>(page, "liveVsReplay")).bad).toBe(0);
});

test.describe("Chromium DevTools pen input", () => {
  test.skip(({ browserName }) => browserName !== "chromium", "CDP pen input is Chromium-only");

  test("pen events with force and tilt from the browser's input layer draw a pressure stroke", async ({
    page,
  }) => {
    await open(page);
    const cdp = await page.context().newCDPSession(page);
    const pts = wave(80, 200, 600, 40, 50, true);
    const send = async (
      type: "mousePressed" | "mouseMoved" | "mouseReleased",
      [x, y, p]: Pt,
      buttons: number,
    ) => {
      const c = await api<{ x: number; y: number }>(page, "toClient", x, y);
      await cdp.send("Input.dispatchMouseEvent", {
        type,
        x: c.x,
        y: c.y,
        button: "left",
        buttons,
        clickCount: type === "mouseMoved" ? 0 : 1,
        pointerType: "pen",
        force: p ?? 0.5,
        tiltX: 25,
        tiltY: -5,
      });
    };
    await send("mousePressed", pts[0], 1);
    for (const p of pts.slice(1)) await send("mouseMoved", p, 1);
    await send("mouseReleased", pts[pts.length - 1], 0);
    await api(page, "whenIdle");
    expect(await api<number>(page, "strokeOps")).toBe(1);
    expect(await api(page, "pen")).toMatchObject({ seen: true, pressure: "real", tilt: "real" });
    expect(await api(page, "lastOpChannels")).toMatchObject({ pressure: true, tilt: true });
    expect((await api<Diff>(page, "liveVsReplay")).bad).toBe(0);
  });
});

/**
 * `devDabHashes()` under Node, pinned in packages/engine/test/stroke.test.ts. Keep the two in
 * step: a change means existing strokes would render differently.
 */
const NODE_DAB_HASHES = [
  "acf90975be87fe1f",
  "b534ca79d0c7c7be",
  "33d20173d06da0af",
  "d1456faa1bedaf22",
  "71b1d90601535b39",
];
