/** Browser/DOM/controller checks with synthetic pen input, not physical tablet evidence.
 * Builds source in memory, intercepts page traffic, starts no Next/DB/Redis service.
 */
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { build } from "vite";
import { chromium, firefox, webkit } from "@playwright/test";

const root = resolve(import.meta.dirname, "..");
const entryId = resolve(root, "pen-check.entry.tsx");
const entry = `
import React, { useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import * as engine from "@drawtogether/engine";
import { Studio } from "@/lib/drawing/studio";
import { PenFeelControl } from "@/components/workspace/panels";
import { loadPenFeel } from "@/lib/drawing/pen-feel";
const store = engine.createDocStore();
store.initialize({ width: 800, height: 600, background: { color: 0xffffff, transparent: false }, createdAt: 1 }, { name: "Layer 1", createdBy: "u1" });
const layer = store.layerIds()[0], canvas = document.getElementById("surface");
const renderer = { camera: { scale: 1, rotation: 0, flipX: false, tx: 0, ty: 0 },
  beginLiveStroke() {}, liveDabsAdded() {}, commitLiveStroke() {}, cancelLiveStroke() {}, invalidate() {} };
const tool = new engine.BrushTool({ store, renderer, author: "u1", seed: () => 1234 }); tool.layerId = layer;
const studio = new Studio({ project: { id: "synthetic-pen-check", role: "owner" }, userId: "u1", serverSave: false });
Object.assign(studio, { engine, tool, store });
function Controls() {
  const state = useSyncExternalStore(studio.subscribe, studio.getState, studio.getState);
  return React.createElement(PenFeelControl, { studio, state });
}
const reactRoot = createRoot(document.getElementById("controls")); reactRoot.render(React.createElement(Controls));
studio.setPenFeel(loadPenFeel());
function draw(pointerType, constant = false, predict = false) {
  const predictions = [], results = [];
  const router = new engine.InputRouter(canvas, { renderer, tool, onPredict: p => { if (p) predictions.push({ ...p }); }, onStroke: r => results.push(r) });
  const rect = canvas.getBoundingClientRect();
  const event = (type, i) => {
    const e = new PointerEvent(type, { pointerId: 7, pointerType, isPrimary: true, button: 0,
      buttons: type === "pointerup" ? 0 : 1, clientX: rect.left + 10 + i * 4, clientY: rect.top + 40,
      pressure: type === "pointerup" ? 0 : constant ? 0.5 : 0.01 + i * 0.025, tiltX: constant ? 0 : 12 });
    if (predict && type === "pointermove") Object.defineProperty(e, "getPredictedEvents", { value: () => [new PointerEvent("pointermove", { clientX: e.clientX + 500, clientY: e.clientY })] });
    canvas.dispatchEvent(e);
  };
  try {
    event("pointerdown", 0); const immediate = tool.drawing;
    for (let i = 1; i <= 24; i++) event("pointermove", i);
    event("pointerup", 24);
    const op = store.ops(layer).at(-1), decoded = engine.decodeSamples(op.samples);
    const replay = engine.generateDabs(store.brush(op.brush), op.seed, decoded), live = tool.dabList;
    const n = live.n * engine.DAB_STRIDE;
    const equal = replay.n === live.n && replay.data.subarray(0, n).every((v, i) => v === live.data[i]);
    return { pointerType, immediate, result: results.at(-1), channels: decoded.channels,
      brush: op.brush, base: tool.brush.hash, pen: tool.penBrush?.hash,
      pressure: decoded.pressure ? Array.from(decoded.pressure.slice(0, decoded.n)) : null,
      maxX: Math.max(...decoded.x.slice(0, decoded.n)), predictions: predictions.length,
      liveReplayEqual: equal, structure: engine.inspectDocument(store.doc).status };
  } finally { router.destroy(); }
}
window.penCheck = { studio, tool, draw, features: {
  pointerEvents: typeof PointerEvent === "function", coalesced: typeof PointerEvent.prototype.getCoalescedEvents === "function",
  predicted: typeof PointerEvent.prototype.getPredictedEvents === "function"
}, close() { reactRoot.unmount(); tool.cancel(); store.destroy(); store.doc.destroy(); } };
`;
const built = await build({
  configFile: false,
  envFile: false,
  root,
  publicDir: false,
  logLevel: "error",
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  resolve: { alias: { "@": root } },
  plugins: [
    {
      name: "pen-check-entry",
      resolveId: (id) => (id === entryId ? "\0pen-check.tsx" : undefined),
      load: (id) => (id === "\0pen-check.tsx" ? entry : undefined),
    },
  ],
  build: {
    write: false,
    minify: false,
    lib: { entry: entryId, name: "PenCheck", formats: ["iife"] },
    rolldownOptions: { output: { codeSplitting: false } },
  },
});
const output = Array.isArray(built) ? built[0].output : built.output;
const code = output.find((item) => item.type === "chunk").code;
const origin = "https://pen.canvastogether.test";
for (const [name, type] of Object.entries({ chromium, firefox, webkit })) {
  const browser = await type.launch({ headless: true });
  try {
    const context = await browser.newContext({ serviceWorkers: "block" });
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url());
      assert.equal(url.origin, origin);
      return route.fulfill(
        url.pathname === "/bundle.js"
          ? { contentType: "application/javascript", body: code }
          : {
              contentType: "text/html",
              body: '<div id="controls"></div><canvas id="surface" width="800" height="600" style="width:800px;height:600px;touch-action:none"></canvas><script src="/bundle.js"></script>',
            },
      );
    });
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(origin);
    await page.waitForFunction(() => !!window.penCheck?.tool.brush);
    assert.deepEqual(errors, []);
    await page.getByRole("button", { name: "Light", exact: true }).click();
    await page.waitForFunction(() => !!window.penCheck.tool.penBrush);
    assert.equal(
      await page.getByRole("button", { name: "Light", exact: true }).getAttribute("aria-pressed"),
      "true",
    );
    const pen = await page.evaluate(() => window.penCheck.draw("pen", false, true));
    assert.equal(pen.immediate, true);
    assert.equal(pen.result.committed, true);
    assert.equal(pen.channels & 1, 1);
    assert.equal(pen.brush, pen.pen);
    assert.notEqual(pen.brush, pen.base);
    assert.ok(pen.pressure.at(-1) > pen.pressure[0]);
    assert.ok(pen.predictions > 0);
    assert.equal(pen.maxX, 106);
    assert.equal(pen.liveReplayEqual, true);
    assert.equal(pen.structure, "valid");
    for (const [pointerType, constant] of [
      ["pen", true],
      ["mouse", false],
      ["touch", false],
    ]) {
      const fallback = await page.evaluate(
        ([p, c]) => window.penCheck.draw(p, c),
        [pointerType, constant],
      );
      assert.equal(fallback.result.committed, true);
      assert.equal(fallback.channels & 1, 0);
      assert.equal(fallback.pressure, null);
      assert.equal(fallback.brush, fallback.base);
      assert.equal(fallback.liveReplayEqual, true);
    }
    await page.getByRole("button", { name: "Firm", exact: true }).click();
    await page.waitForFunction(() => window.penCheck.studio.getState().penFeel === "firm");
    await page.reload();
    await page.waitForFunction(
      () =>
        window.penCheck?.studio.getState().penFeel === "firm" && !!window.penCheck.tool.penBrush,
    );
    assert.equal(
      await page.getByRole("button", { name: "Firm", exact: true }).getAttribute("aria-pressed"),
      "true",
    );
    await page.evaluate(() => {
      Object.defineProperty(window, "localStorage", {
        configurable: true,
        get() {
          throw new Error("storage denied");
        },
      });
    });
    await page.getByRole("button", { name: "Default", exact: true }).click();
    await page.waitForFunction(
      () =>
        window.penCheck.studio.getState().penFeel === "default" &&
        window.penCheck.tool.penBrush === null,
    );
    assert.deepEqual(errors, []);
    console.log(
      JSON.stringify({
        browser: name,
        version: browser.version(),
        status: "PASS",
        syntheticInputOnly: true,
        cases: [
          "light contact startup",
          "pressure response UI",
          "pen/fallback/mouse/touch separation",
          "transient prediction",
          "live/replay equality",
          "preference reload",
          "storage denial",
        ],
        features: await page.evaluate(() => window.penCheck.features),
        physicalDevice: "NOT VERIFIED",
      }),
    );
    await page.evaluate(() => window.penCheck.close());
    await context.close();
  } finally {
    await browser.close();
  }
}
