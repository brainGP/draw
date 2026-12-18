/**
 * Service-free tool regression: real Studio, WebGL renderer, IndexedDB and shared controls.
 * Builds in memory, intercepts every request locally, starts no Next/DB/Redis service.
 * Private control exports are added only to the in-memory test bundle, not application files.
 * Browser clock verifies the 450 ms hold and cancellation without changing production timing.
 * Results/screenshots go to a new OS temporary directory. This is synthetic browser evidence,
 * not proof of production room delivery or physical pen/touch hardware.
 * Run from repo root: env -u REALTIME_TICKET_SECRET node apps/web/scripts/shape-browser-check.mjs
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { writeFileSync, readFileSync, readdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
const repo = resolve(import.meta.dirname, "../../..");
const artifacts = mkdtempSync(join(tmpdir(), "canvastogether-shapes-"));
const require = createRequire(repo + "/package.json");
const { build } = await import(require.resolve("vite"));
const { compile } = await import(require.resolve("@tailwindcss/node"));
const { Scanner } = require("@tailwindcss/oxide");
const scanner = new Scanner({ sources: [] });
function sources(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? sources(join(dir, e.name))
      : /\.tsx?$/.test(e.name)
        ? [
            {
              content: readFileSync(join(dir, e.name), "utf8"),
              extension: e.name.endsWith(".tsx") ? "tsx" : "ts",
            },
          ]
        : [],
  );
}
const css = (
  await compile(readFileSync(repo + "/apps/web/app/globals.css", "utf8"), {
    base: repo + "/apps/web/app",
    onDependency() {},
  })
).build(
  scanner.scanFiles(sources(repo + "/apps/web/components").concat(sources(repo + "/apps/web/lib"))),
);
const { chromium, firefox, webkit } = require("@playwright/test");
const entry = `
import {Studio} from '@/lib/drawing/studio';
import React,{useSyncExternalStore} from 'react';
import {createRoot} from 'react-dom/client';
import {HintProvider} from '@/components/ui/hint';
import {CheckToolButton,CheckShapeOptions,CheckTools} from '@/components/workspace/workspace-shell';
import {inspectDocument,BRUSH_PRESETS} from '@drawtogether/engine';
const project={id:'browser-shape-'+crypto.randomUUID(),role:'owner',canvasWidth:800,canvasHeight:600,backgroundColor:'#ffffff',backgroundTransparent:false,thumbnailUrl:'/none'};
const canvas=document.getElementById('art');
const studio=new Studio({project,userId:'browser-user',serverSave:false});
studio.setOverlay(document.getElementById('overlay'));
studio.enableTestHandle();
const reactRoot=createRoot(document.getElementById('controls'));
function Controls(){const state=useSyncExternalStore(studio.subscribe,studio.getState,studio.getState);return React.createElement(React.Fragment,null,React.createElement('div',{id:'rail',style:{position:'absolute',top:100,left:12,zIndex:20,display:'flex',flexDirection:'column',gap:4}},CheckTools.map(tool=>React.createElement(CheckToolButton,{key:tool.id,studio,state,tool,presets:BRUSH_PRESETS}))),React.createElement('div',{id:'options',style:{position:'absolute',top:12,left:12,zIndex:20,display:'flex',gap:8}},state.tool==='shape'?React.createElement(CheckShapeOptions,{studio,state}):null));}
reactRoot.render(React.createElement(HintProvider,null,React.createElement(Controls)));
window.check={studio,removeControls:()=>reactRoot.unmount(),inspect:()=>inspectDocument(studio.internals.store.doc).status,ops:()=>studio.internals.store.ops(studio.getState().activeLayerId),async restart(){await studio.internals.persistence.flush();await studio.dispose();await studio.start(canvas);},ready:studio.start(canvas)};
`;
const built = await build({
  root: repo + "/apps/web",
  configFile: false,
  envDir: false,
  publicDir: false,
  logLevel: "error",
  resolve: { alias: { "@": repo + "/apps/web" } },
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  plugins: [
    {
      name: "inline-shape",
      transform(code, id) {
        if (id.endsWith("/components/workspace/workspace-shell.tsx"))
          return {
            code:
              code +
              "\nexport {ToolButton as CheckToolButton,ShapeOptions as CheckShapeOptions,TOOLS as CheckTools};",
            map: null,
          };
      },
      resolveId: (id) =>
        id === repo + "/apps/web/shape-check.entry.ts" ? "\0shape-entry" : undefined,
      load: (id) => (id === "\0shape-entry" ? entry : undefined),
    },
  ],
  build: {
    write: false,
    minify: false,
    lib: { entry: repo + "/apps/web/shape-check.entry.ts", name: "ShapeCheck", formats: ["iife"] },
    rolldownOptions: { output: { codeSplitting: false } },
  },
});
const output = Array.isArray(built) ? built[0].output : built.output;
const js = output.find((x) => x.type === "chunk").code;
const results = [];
for (const [name, type] of Object.entries({ chromium, firefox, webkit })) {
  const browser = await type.launch({ headless: true });
  try {
    const context = await browser.newContext({
      viewport: { width: 1000, height: 760 },
      serviceWorkers: "block",
    });
    const origin = "https://shapes.canvastogether.test";
    const serve = (route) => {
      const url = new URL(route.request().url());
      assert.equal(url.origin, origin, "Unexpected network");
      return route.fulfill(
        url.pathname === "/bundle.js"
          ? { contentType: "application/javascript", body: js }
          : {
              contentType: "text/html",
              body:
                "<style>" +
                css +
                '</style><div id="controls"></div><style>body{margin:0}canvas{position:absolute;inset:0;width:100%;height:100%;touch-action:none}#overlay{pointer-events:none}</style><canvas id="art" tabindex="0"></canvas><canvas id="overlay"></canvas><script>globalThis.process={env:{NODE_ENV:"production"},browser:true}</script><script src="/bundle.js"></script>',
            },
      );
    };
    await context.route("**/*", serve);
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => {
      errors.push(e.message);
      console.error("BROWSER_ERROR", name, e.stack);
    });
    page.on("console", (msg) => {
      if (msg.type() === "error") console.error("BROWSER_CONSOLE", name, msg.text());
    });
    await page.goto(origin);
    await page.waitForFunction(
      () => window.check?.studio.getState().status === "ready",
      {},
      { timeout: 30000 },
    );
    const drag = async (a, b) => {
      await page.mouse.move(a.x, a.y);
      await page.mouse.down();
      await page.mouse.move(b.x, b.y, { steps: 16 });
      await page.mouse.up();
    };
    assert.equal(await page.evaluate(() => check.studio.getState().shapeKind), "line");
    const button = page.locator('button[data-tool="shape"]');
    await button.click();
    // The very first shape on a new canvas: zero duration, no move events and no RAF
    // between down/up. Synthetic Pointer Events are deliberate here, not hardware proof.
    const rapidCases = await page.evaluate(async () => {
      const results = [];
      const surface = document.getElementById("art");
      const studio = check.studio;
      const send = (type, pointerType, x, y, extra = {}) =>
        surface.dispatchEvent(
          new PointerEvent(type, {
            bubbles: true,
            pointerType,
            pointerId: 44,
            isPrimary: true,
            button: 0,
            buttons: type === "pointerup" ? 0 : 1,
            clientX: x,
            clientY: y,
            ...extra,
          }),
        );
      for (const pointerType of ["touch", "mouse", "pen"]) {
        for (const zoom of [1, 2, 4, 8]) {
          studio.zoomTo(zoom);
          const before = __dtStudio.opCount();
          send("pointerdown", pointerType, 500, 380);
          send("pointerup", pointerType, 500.25, 380);
          if (__dtStudio.opCount() !== before + 1)
            throw new Error(`Rapid ${pointerType} line failed at zoom ${zoom}`);
          const store = studio.internals.store;
          const op = store.ops(studio.getState().activeLayerId).at(-1);
          const pixels = await __dtStudio.colorAt(
            op.bbox[0] + op.bbox[2] / 2,
            op.bbox[1] + op.bbox[3] / 2,
          );
          if (pixels === 0xffffff)
            throw new Error(`Rapid line was stored but invisible (${pointerType}, zoom ${zoom})`);
          results.push({ pointerType, zoom, moves: 0, canvasDrag: 0.25 / zoom, visible: true });
          studio.undo();
          if (__dtStudio.opCount() !== before) throw new Error("Rapid line undo mismatch");
        }
      }
      for (const kind of ["rectangle", "triangle", "pentagon"]) {
        studio.setShape({ shapeKind: kind, shapeFilled: true });
        for (const zoom of [1, 4, 8]) {
          studio.zoomTo(zoom);
          const before = __dtStudio.opCount();
          send("pointerdown", "mouse", 500, 380);
          send("pointerup", "mouse", 500 + 0.125 * zoom, 380 + 0.125 * zoom);
          if (__dtStudio.opCount() !== before + 1)
            throw new Error(`Tiny filled ${kind} was dropped`);
          const op = studio.internals.store.ops(studio.getState().activeLayerId).at(-1);
          const pixel = await __dtStudio.colorAt(
            op.bbox[0] + op.bbox[2] / 2,
            op.bbox[1] + op.bbox[3] / 2,
          );
          if (pixel === 0xffffff)
            throw new Error(`Tiny filled ${kind} disappeared at zoom ${zoom}`);
          results.push({ kind, filled: true, zoom, canvasDrag: 0.125, visible: true });
          studio.undo();
        }
      }
      studio.setShape({ shapeKind: "line", shapeFilled: false });
      // After a pen, touch is navigation: do not mistake palm rejection for a failed line.
      const before = __dtStudio.opCount();
      const camera = { ...studio.internals.renderer.camera };
      send("pointerdown", "touch", 500, 380);
      send("pointermove", "touch", 520, 390);
      send("pointerup", "touch", 520, 390);
      if (__dtStudio.opCount() !== before || studio.internals.renderer.camera.tx === camera.tx) {
        throw new Error("Pen + touch navigation changed drawing state");
      }
      studio.fit();
      return results;
    });
    assert.equal(
      await page.locator('[data-testid="tool-types-shape"][data-state="open"]').count(),
      0,
    );
    await button.click();
    await page.getByRole("menuitemradio", { name: "Rectangle", exact: true }).click();
    assert.equal(await page.evaluate(() => check.studio.getState().shapeKind), "rectangle");
    assert.equal(await button.locator("svg.lucide-square").count(), 1);
    await page.clock.install({ time: new Date("2030-01-01T00:00:00Z") });
    await page.clock.pauseAt(new Date("2030-01-01T00:00:01Z"));
    await page.evaluate(() => check.studio.setTool("brush"));
    await button.hover();
    await page.mouse.down();
    await page.clock.runFor(449);
    assert.equal(
      await page.locator('[data-testid="tool-types-shape"][data-state="open"]').count(),
      0,
    );
    await page.clock.runFor(1);
    await page.getByTestId("tool-types-shape").waitFor({ state: "visible" });
    assert.equal(await page.evaluate(() => check.studio.getState().tool), "shape");
    await page.mouse.up();
    assert.equal(await page.getByTestId("tool-types-shape").isVisible(), true);
    await page.keyboard.press("Escape");
    await page.evaluate(() => check.studio.setTool("brush"));
    await page.waitForFunction(
      () =>
        document.querySelector('button[data-tool="shape"]').getAttribute("aria-pressed") ===
        "false",
    );
    await button.hover();
    await page.mouse.down();
    const triggerBounds = await button.boundingBox();
    await page.mouse.move(triggerBounds.x + triggerBounds.width + 64, triggerBounds.y + 60);

    await page.clock.runFor(500);
    await page.mouse.up();
    assert.equal(
      await page.locator('[data-testid="tool-types-shape"][data-state="open"]').count(),
      0,
    );
    assert.equal(await page.evaluate(() => check.studio.getState().tool), "brush");
    await button.hover();
    await page.mouse.down();
    await page.evaluate(() => check.studio.setLock("test lock"));
    await page.clock.runFor(500);
    await page.mouse.up();
    assert.equal(
      await page.locator('[data-testid="tool-types-shape"][data-state="open"]').count(),
      0,
    );
    await page.evaluate(() => check.studio.setLock(null));
    await page.clock.resume();
    await button.click();
    await page.getByRole("spinbutton", { name: "Shape line width" }).fill("7");
    assert.equal(await page.evaluate(() => check.studio.getState().shapeWidth), 7);
    await page.evaluate(() => {
      check.studio.setTool("shape");
      check.studio.setShape({ shapeKind: "line" });
    });
    await drag({ x: 200, y: 200 }, { x: 400, y: 200 });
    await drag({ x: 500, y: 200 }, { x: 500, y: 400 });
    assert.equal(await page.evaluate(() => __dtStudio.opCount()), 2);
    assert.equal(await page.evaluate(() => check.studio.getState().tool), "shape");
    assert.equal(await page.evaluate(() => check.studio.getState().selection), null);
    await page.evaluate(() => {
      check.studio.undo();
      check.studio.undo();
    });
    assert.equal(await page.evaluate(() => __dtStudio.opCount()), 0);
    for (const [i, kind] of ["line", "rectangle", "triangle", "pentagon"].entries()) {
      await page.evaluate((kind) => {
        check.studio.setTool("shape");
        check.studio.setShape({ shapeKind: kind, shapeFilled: false });
      }, kind);
      await drag({ x: 180 + i * 150, y: 200 }, { x: 290 + i * 150, y: 340 });
      await page.waitForFunction((n) => __dtStudio.opCount() === n, i + 1);
      assert.equal(await page.evaluate(() => check.studio.getState().tool), "shape");
      await page.keyboard.press("v");
      assert.equal(await page.evaluate(() => check.studio.getState().selection?.count), 1);
      assert.equal(await page.evaluate(() => __dtStudio.selectionHandles().length), 9);
      await page.waitForFunction(() => __dtStudio.selectionPreview()?.[0] !== null);
      await page.waitForFunction(() => {
        const c = document.getElementById("overlay");
        const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
        return d.some((v, i) => i % 4 === 3 && v > 0);
      });
      assert.equal(await page.evaluate(() => check.studio.getState().selection?.count), 1);
      const handles = await page.evaluate(() => __dtStudio.selectionHandles());
      const se = handles.find((h) => h.id === "se");
      await drag(se, { x: se.x + 20, y: se.y + 10 });
      assert.equal(await page.evaluate(() => check.studio.getState().selection.changed), true);
      const h2 = await page.evaluate(() => __dtStudio.selectionHandles());
      const nw = h2.find((h) => h.id === "nw"),
        se2 = h2.find((h) => h.id === "se");
      const mid = { x: (nw.x + se2.x) / 2, y: (nw.y + se2.y) / 2 };
      await drag(mid, { x: mid.x + 12, y: mid.y + 15 });
      const h3 = await page.evaluate(() => __dtStudio.selectionHandles());
      const rot = h3.find((h) => h.id === "rotate");
      await drag(rot, { x: rot.x + 35, y: rot.y + 15 });
      await page.evaluate(() => check.studio.commitSelection());
      assert.equal(await page.evaluate(() => check.inspect()), "valid");
    }
    const transformedShapes = await page.evaluate(() =>
      check.ops().map((o) => ({ pts: o.pts, m: o.m })),
    );
    await page.evaluate(() => check.studio.undo());
    assert.equal(await page.evaluate(() => __dtStudio.opCount()), 4);
    await page.evaluate(() => check.studio.redo());
    assert.deepEqual(
      await page.evaluate(() => check.ops().map((o) => ({ pts: o.pts, m: o.m }))),
      transformedShapes,
    );
    // Exercise every other toolbar tool through actual DOM clicks and actual WebGL/IDB.
    // A synthetic, temporary layer isolates this smoke test from the shape replay fixture.
    const originalLayer = await page.evaluate(() => {
      const layer = check.studio.getState().activeLayerId;
      check.studio.addLayer();
      return layer;
    });
    const clickTool = async (id) => {
      await page.locator(`button[data-tool="${id}"]`).click();
      assert.equal(await page.evaluate(() => check.studio.getState().tool), id);
    };
    const opCount = () => page.evaluate(() => __dtStudio.opCount());
    const world = (x, y) =>
      page.evaluate(
        ({ x, y }) => {
          const { engine, renderer } = check.studio.internals;
          return engine.viewToCanvas(renderer.camera, { x, y });
        },
        { x, y },
      );
    const pixelAt = (p) => page.evaluate((p) => __dtStudio.colorAt(p.x, p.y), p);
    await clickTool("brush");
    await page.evaluate(() => {
      check.studio.setPreset("ink");
      check.studio.setColor(0xff0000);
      check.studio.setSmoothing(0);
    });
    let count = await opCount();
    await drag({ x: 400, y: 500 }, { x: 430, y: 500 });
    assert.equal(await opCount(), count + 1, "Brush must commit its first stroke");
    const brushPoint = await world(415, 500);
    assert.notEqual(await pixelAt(brushPoint), 0xffffff);
    await clickTool("eraser");
    count = await opCount();
    await drag({ x: 390, y: 500 }, { x: 440, y: 500 });
    assert.equal(await opCount(), count + 1, "Eraser must commit");
    assert.equal(
      await page.evaluate(() => {
        const op = check.ops().at(-1);
        return op.k === "stroke" && check.studio.internals.store.brush(op.brush).eraser;
      }),
      true,
      "Eraser must use an erase brush, not the previous paint brush",
    );
    assert.equal(await pixelAt(brushPoint), 0xffffff, "Eraser must actually remove paint");
    await page.evaluate(() => check.studio.undo());
    assert.notEqual(await pixelAt(brushPoint), 0xffffff);
    await page.evaluate(() => check.studio.redo());
    assert.equal(await pixelAt(brushPoint), 0xffffff);
    await clickTool("lasso");
    count = await opCount();
    await page.mouse.move(350, 450);
    await page.mouse.down();
    for (const [x, y] of [
      [450, 450],
      [450, 550],
      [350, 550],
      [350, 450],
    ])
      await page.mouse.move(x, y);
    await page.mouse.up();
    assert.equal(await opCount(), count + 1, "Lasso fill must commit");
    const lassoPoint = await world(400, 480);
    assert.notEqual(await pixelAt(lassoPoint), 0xffffff);
    await clickTool("fill");
    await page.evaluate(() => {
      check.studio.setColor(0x22aa66);
      check.studio.setFill({ style: "solid", gap: 0, expand: 0, soften: 0 });
    });
    count = await opCount();
    await page.mouse.click(800, 600);
    await page.waitForFunction(
      () =>
        !check.studio.getState().filling &&
        check.studio.getState().toolNotice?.includes("background"),
    );
    assert.equal(await opCount(), count, "Background fill must not append any patches");
    const backgroundPoint = await world(800, 600);
    assert.equal(await pixelAt(backgroundPoint), 0xffffff);
    const originalInside = await pixelAt(lassoPoint);
    await page.mouse.click(400, 480);
    await page.waitForFunction(
      (n) => !check.studio.getState().filling && __dtStudio.opCount() > n,
      count,
    );
    assert.ok((await opCount()) > count, "Bucket fill must persist its real patch");
    const fillPoint = lassoPoint;
    assert.equal(await pixelAt(fillPoint), 0x22aa66);
    await page.evaluate(() => check.studio.undo());
    assert.equal(await pixelAt(fillPoint), originalInside);
    await page.evaluate(() => check.studio.redo());
    assert.equal(await pixelAt(fillPoint), 0x22aa66);
    await clickTool("eyedropper");
    await page.evaluate(() => check.studio.setColor(0x123456));
    count = await opCount();
    await page.mouse.click(400, 480);
    assert.equal(await page.evaluate(() => check.studio.getState().color), 0x22aa66);
    assert.equal(await page.evaluate(() => check.studio.getState().tool), "brush");
    assert.equal(await opCount(), count, "Eyedropper must not draw");
    await clickTool("select");
    await drag({ x: 385, y: 465 }, { x: 420, y: 490 });
    await page.waitForFunction(() => (check.studio.getState().selection?.count ?? 0) > 0);
    assert.equal(await opCount(), count, "Selection must not mutate artwork");
    await clickTool("hand");
    const cameraBefore = await page.evaluate(() => ({ ...check.studio.internals.renderer.camera }));
    await drag({ x: 600, y: 550 }, { x: 650, y: 580 });
    assert.notEqual(
      await page.evaluate(() => check.studio.internals.renderer.camera.tx),
      cameraBefore.tx,
    );
    assert.equal(await opCount(), count, "Hand navigation must not draw");
    await page.evaluate((originalLayer) => {
      check.studio.removeLayer();
      check.studio.setActiveLayer(originalLayer);
      check.studio.setTool("select");
      check.studio.fit();
    }, originalLayer);
    const before = await page.evaluate(() => check.ops().map((o) => ({ pts: o.pts, m: o.m })));
    assert.equal(await opCount(), 4);
    const replay = await page.evaluate(() => __dtStudio.liveVsRebuild());
    assert.equal(replay.bad, 0);
    const snapshot = await page.evaluate(() => __dtStudio.artworkPixels());
    await page.screenshot({ path: artifacts + "/" + name + ".png" });
    await page.evaluate(() => check.restart());
    await page.waitForFunction(() => check.studio.getState().status === "ready");
    assert.equal(await page.evaluate(() => __dtStudio.opCount()), 4);
    assert.deepEqual(
      await page.evaluate(() => check.ops().map((o) => ({ pts: o.pts, m: o.m }))),
      before,
    );
    const restored = await page.evaluate(() => __dtStudio.artworkPixels());
    assert.deepEqual(restored, snapshot, "IndexedDB restore must keep actual artwork pixels");
    assert.deepEqual(errors, []);
    results.push({
      browser: name,
      version: browser.version(),
      shapes: 4,
      rapidCases,
      toolbarTools: ["shape", "brush", "eraser", "lasso", "fill", "eyedropper", "select", "hand"],
      defaultLine: true,
      consecutiveDrawing: true,
      selectLatestWithV: true,
      sharedToolClickMenu: true,
      longPressAndCancellation: true,
      iconTracksShape: true,
      widthControl: true,
      selectionVisible: true,
      moveResizeRotate: true,
      undoRedo: true,
      indexedDbReload: true,
      artworkPixelsEqual: true,
      replay,
    });
    await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now() + 1000)));
    await page.evaluate(() => check.studio.setTool("brush"));
    await button.hover();
    await page.mouse.down();
    await page.evaluate(() => check.removeControls());
    await page.clock.runFor(500);
    await page.mouse.up();
    assert.equal(
      await page.evaluate(() => check.studio.getState().tool),
      "brush",
      "Unmount must cancel pending hold",
    );
    await page.clock.resume();
    await page.evaluate(() => check.studio.dispose());
    await context.close();
    const touchContext = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      serviceWorkers: "block",
    });
    try {
      await touchContext.route("**/*", serve);
      const touchPage = await touchContext.newPage();
      const touchErrors = [];
      touchPage.on("pageerror", (e) => touchErrors.push(e.message));
      await touchPage.goto(origin);
      await touchPage.waitForFunction(() => window.check?.studio.getState().status === "ready");
      const toolIds = ["select", "brush", "eraser", "shape", "lasso", "fill", "eyedropper", "hand"];
      for (const id of toolIds) {
        await touchPage.evaluate(
          (id) => check.studio.setTool(id === "hand" ? "brush" : "hand"),
          id,
        );
        const control = touchPage.locator(`button[data-tool="${id}"]`);
        await control.tap();
        assert.equal(
          await touchPage.evaluate(() => check.studio.getState().tool),
          id,
          `${name}: first tap must select ${id}`,
        );
      }
      await touchPage.locator('button[data-tool="shape"]').tap();
      await touchPage.evaluate(() => {
        const c = document.getElementById("art");
        check.studio.zoomTo(4);
        for (const [type, x] of [
          ["pointerdown", 200],
          ["pointerup", 200.25],
        ]) {
          c.dispatchEvent(
            new PointerEvent(type, {
              bubbles: true,
              pointerType: "touch",
              pointerId: 7,
              isPrimary: true,
              button: 0,
              buttons: type === "pointerup" ? 0 : 1,
              clientX: x,
              clientY: 420,
            }),
          );
        }
      });
      assert.equal(
        await touchPage.evaluate(() => __dtStudio.opCount()),
        1,
        "First touch line must persist",
      );
      assert.deepEqual(touchErrors, []);
      results.at(-1).touchProfile = {
        width: 390,
        height: 844,
        firstTapTools: toolIds,
        rapidFirstLine: true,
        physicalDevice: "NOT VERIFIED",
      };
      await touchPage.evaluate(() => check.studio.dispose());
    } finally {
      await touchContext.close();
    }
  } finally {
    await browser.close();
  }
}
writeFileSync(artifacts + "/results.json", JSON.stringify(results, null, 2));
console.log(
  JSON.stringify(
    {
      artifacts,
      results: results.map(({ rapidCases, ...rest }) => ({
        ...rest,
        rapidCases: rapidCases.length,
      })),
    },
    null,
    2,
  ),
);
