/**
 * Service-free image/selection audit: real Studio, CanvasSync, WebGL and IndexedDB.
 * Builds in memory, intercepts every request locally, starts no Next/DB/Redis service.
 * Private control exports are added only to the in-memory test bundle, not application files.
 * Results/screenshots go to a new OS temporary directory. This is synthetic browser evidence,
 * not proof of production room delivery or physical pen/touch hardware.
 * Run from repo root: env -u REALTIME_TICKET_SECRET node apps/web/scripts/image-reference-browser-check.mjs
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
const Y = require("yjs");
const { gunzipSync } = require("node:zlib");
const entry = `
import {Studio} from '@/lib/drawing/studio';
import React,{useSyncExternalStore} from 'react';
import {createRoot} from 'react-dom/client';
import {HintProvider} from '@/components/ui/hint';
import {CheckToolButton,CheckTools,CheckSelectOptions} from '@/components/workspace/workspace-shell';
import {LayersPanel} from '@/components/workspace/panels';
import * as E from '@drawtogether/engine';
const user=new URLSearchParams(location.search).get('user')||'alice';
const updates=new Set(),synced=new Set();
const connection={onUpdate(_id,cb){updates.add(cb);return()=>updates.delete(cb)},onSynced(cb){synced.add(cb);return()=>synced.delete(cb)},onEpoch(){return()=>{}},onLive(){return()=>{}}};
window.transport={receive(bytes){for(const cb of updates)cb(Uint8Array.from(bytes),null,1)},reconnect(){for(const cb of synced)cb()}};
const gpu={textures:new Set(),framebuffers:new Set()};
for(const [create,remove,set] of [['createTexture','deleteTexture',gpu.textures],['createFramebuffer','deleteFramebuffer',gpu.framebuffers]]){
 const originalCreate=WebGL2RenderingContext.prototype[create],originalRemove=WebGL2RenderingContext.prototype[remove];
 WebGL2RenderingContext.prototype[create]=function(...args){const value=originalCreate.apply(this,args);if(value)set.add(value);return value};
 WebGL2RenderingContext.prototype[remove]=function(value){set.delete(value);return originalRemove.call(this,value)};
}
const project={id:'local-image-audit',canvasEpoch:1,roomId:'test-room',role:'owner',canvasWidth:800,canvasHeight:600,backgroundColor:'#ffffff',backgroundTransparent:false,thumbnailUrl:'/none'};
const canvas=document.getElementById('art');
const studio=new Studio({project,userId:user,room:{roomId:'test-room',connection,person:()=>null}});
studio.setOverlay(document.getElementById('overlay'));studio.setInsets({top:80,right:300,bottom:20,left:70});studio.enableTestHandle();
const root=createRoot(document.getElementById('controls'));
function Controls(){const state=useSyncExternalStore(studio.subscribe,studio.getState,studio.getState);return React.createElement(HintProvider,null,React.createElement('div',{style:{position:'absolute',left:12,top:90,zIndex:20,display:'flex',flexDirection:'column',gap:4}},CheckTools.map(tool=>React.createElement(CheckToolButton,{key:tool.id,studio,state,tool,presets:E.BRUSH_PRESETS}))),React.createElement('div',{style:{position:'absolute',top:12,left:80,zIndex:20,display:'flex',background:'white',borderRadius:24,padding:8}},state.tool==='select'?React.createElement(CheckSelectOptions,{studio,state}):null),React.createElement('div',{style:{position:'absolute',right:12,top:90,zIndex:20,width:270,background:'white',padding:12,borderRadius:20}},React.createElement(LayersPanel,{studio,state})));}
root.render(React.createElement(Controls));
window.audit={studio,E,async makeImage(){const c=document.createElement('canvas');c.width=1600;c.height=1792;const ctx=c.getContext('2d');ctx.fillStyle='#3060d0';ctx.fillRect(0,0,c.width,c.height);ctx.fillStyle='#e84030';ctx.fillRect(50,50,300,300);ctx.clearRect(650,700,150,150);const blob=await new Promise(r=>c.toBlob(r,'image/png'));return new File([blob],'Reference.png',{type:'image/png'})},scene(){const s=studio.internals.store;return JSON.stringify(s.layers().map(l=>({id:l.id,opacity:l.opacity,ops:s.ops(l.id)})))},pixel:async(x,y)=>{const r=studio.internals.renderer;await r.whenIdle();r.frame(true);const p=E.canvasToView(r.camera,{x,y}),gl=canvas.getContext('webgl2'),dpr=r.viewport.dpr,px=new Uint8Array(4);gl.bindFramebuffer(gl.FRAMEBUFFER,null);gl.readPixels(Math.floor(p.x*dpr),gl.drawingBufferHeight-1-Math.floor(p.y*dpr),1,1,gl.RGBA,gl.UNSIGNED_BYTE,px);return(px[0]<<16)|(px[1]<<8)|px[2]},gpu:()=>({textures:gpu.textures.size,framebuffers:gpu.framebuffers.size}),async close(){root.unmount();await studio.dispose();return this.gpu()}};
window.audit.ready=studio.start(canvas);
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
              "\nexport {ToolButton as CheckToolButton,ShapeOptions as CheckShapeOptions,TOOLS as CheckTools,SelectOptions as CheckSelectOptions};",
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
  const contexts = [],
    pages = new Set(),
    rejectUpdates = new Set();
  const server = new Y.Doc();
  let accepted = 0;
  try {
    const origin = "https://images.canvastogether.test";
    const headers = () => ({
      "Content-Type": "application/octet-stream",
      "X-Canvas-Epoch": "1",
      "X-State-Vector": Buffer.from(Y.encodeStateVector(server)).toString("base64"),
    });
    const errors = [];
    const peer = async (user) => {
      const context = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        serviceWorkers: "block",
      });
      contexts.push(context);
      await context.route("**/*", async (route) => {
        const request = route.request(),
          url = new URL(request.url());
        assert.equal(url.origin, origin, "External request");
        if (url.pathname.endsWith("/sync")) {
          await route.fulfill({
            body: Buffer.from(
              Y.encodeStateAsUpdate(server, new Uint8Array(request.postDataBuffer())),
            ),
            headers: headers(),
          });
          return;
        }
        if (url.pathname.endsWith("/updates")) {
          const sender = request.frame().page();
          if (rejectUpdates.has(sender)) {
            await route.fulfill({
              status: 503,
              json: { error: { message: "Synthetic offline test" } },
            });
            return;
          }
          const raw = request.postDataBuffer();
          const update = request.headers()["x-body-encoding"] === "gzip" ? gunzipSync(raw) : raw;
          Y.applyUpdate(server, new Uint8Array(update));
          accepted++;
          await route.fulfill({ json: { ok: true, historyUsed: 0.1 } });
          for (const page of pages)
            if (page !== sender && !page.isClosed())
              await page.evaluate((bytes) => transport.receive(bytes), Array.from(update));
          return;
        }
        if (url.pathname.endsWith("/live")) {
          await route.fulfill({ status: 204, body: "" });
          return;
        }
        if (url.pathname === "/bundle.js") {
          await route.fulfill({ contentType: "application/javascript", body: js });
          return;
        }
        if (url.pathname !== "/") throw new Error("Unexpected path " + url.pathname);
        await route.fulfill({
          contentType: "text/html",
          body:
            "<style>" +
            css +
            '</style><div id="controls"></div><style>body{margin:0}canvas{position:absolute;inset:0;width:100%;height:100%;touch-action:none}#overlay{pointer-events:none}</style><canvas id="art" tabindex="0"></canvas><canvas id="overlay"></canvas><script>globalThis.process={env:{NODE_ENV:"production"},browser:true}</script><script src="/bundle.js"></script>',
        });
      });
      const page = await context.newPage();
      pages.add(page);
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(origin + "/?user=" + user);
      await page.waitForFunction(() => audit?.studio.getState().status === "ready");
      await page.evaluate(() => audit.studio.flushSync());
      return page;
    };
    const a = await peer("alice"),
      b = await peer("bob");
    const waitEqual = async () => {
      await a.evaluate(() => audit.studio.flushSync());
      await b.evaluate(() => audit.studio.flushSync());
      await a.waitForFunction(() => audit.studio.getState().sync !== "pending");
      await b.waitForFunction(() => audit.studio.getState().sync !== "pending");
      assert.equal(
        await a.evaluate(() => audit.scene()),
        await b.evaluate(() => audit.scene()),
        "Independent clients must converge",
      );
    };
    await a.evaluate(async () => {
      await audit.studio.importImage(await audit.makeImage());
    });
    await waitEqual();
    const image = await a.evaluate(() => audit.studio.getState().activeLayerId);
    const imageOps = await a.evaluate((id) => audit.studio.internals.store.ops(id).length, image);
    assert.equal(imageOps, 195);
    assert.equal(
      await a.evaluate(() => audit.studio.getState().selection.count),
      1,
      "195 pieces must be one image",
    );
    assert.equal(await a.evaluate(() => audit.studio.getState().selection.image), true);
    await a.evaluate(() => audit.studio.cancelSelection());
    const originalArt = await a.evaluate(() => __dtStudio.artworkPixels());
    const imagePoint = await a.evaluate(() =>
      audit.E.canvasToView(audit.studio.internals.renderer.camera, { x: 400, y: 300 }),
    );
    await a.mouse.click(imagePoint.x, imagePoint.y);
    await a.waitForFunction(() => audit.studio.getState().selection?.count === 1);
    assert.deepEqual(await a.evaluate(() => audit.studio.getState().selection.layers), [image]);
    const hashes = await a.evaluate(
      (id) => audit.studio.internals.store.ops(id).map((o) => o.place.patch),
      image,
    );
    await a.getByRole("button", { name: "Place image beside canvas", exact: true }).click();
    await waitEqual();
    await b.evaluate(() => audit.studio.fit());
    const outside = await a.evaluate((id) => {
      const s = audit.studio.internals.store;
      const bounds = audit.E.opsBounds(s.ops(id));
      return { x: bounds[0] + bounds[2] / 2, y: bounds[1] + bounds[3] / 2, bounds };
    }, image);
    assert.ok(outside.bounds[0] >= 800, "Reference must be outside canvas after Done");
    const ca = await a.evaluate((p) => audit.pixel(p.x, p.y), outside),
      cb = await b.evaluate((p) => audit.pixel(p.x, p.y), outside);
    assert.notEqual(ca, 0xe9e9f1, "Unselected reference must stay visible");
    assert.equal(ca, cb);
    assert.deepEqual(
      await a.evaluate(
        (id) => audit.studio.internals.store.ops(id).map((o) => o.place.patch),
        image,
      ),
      hashes,
      "Transforms must reuse original encoded pieces",
    );
    assert.notDeepEqual(
      await a.evaluate(() => __dtStudio.artworkPixels()),
      originalArt,
      "Moving image off-canvas must remove it from exported artwork",
    );
    const artWithoutReference = await a.evaluate(() => __dtStudio.artworkPixels());
    await a.evaluate((id) => audit.studio.updateLayer(id, { opacity: 0.25 }), image);
    await waitEqual();
    const fadedA = await a.evaluate((p) => audit.pixel(p.x, p.y), outside),
      fadedB = await b.evaluate((p) => audit.pixel(p.x, p.y), outside);
    assert.notEqual(fadedA, ca);
    assert.equal(fadedA, fadedB, "Reference opacity must sync");
    assert.deepEqual(
      await a.evaluate(() => __dtStudio.artworkPixels()),
      artWithoutReference,
      "Reference opacity outside must not affect exports",
    );
    await a.evaluate((id) => audit.studio.updateLayer(id, { visible: false }), image);
    await waitEqual();
    assert.equal(await a.evaluate((p) => audit.pixel(p.x, p.y), outside), 0xe9e9f1);
    await a.evaluate((id) => audit.studio.updateLayer(id, { visible: true }), image);
    await waitEqual();
    // Concurrent new shapes, then duplicate delivery through the real CanvasSync receiver.
    await Promise.all([
      a.evaluate(() => {
        audit.studio.setTool("shape");
        audit.studio.setShape({ shapeKind: "triangle" });
        const c = document.getElementById("art");
        for (const [type, x, y] of [
          ["pointerdown", 300, 300],
          ["pointerup", 360, 360],
        ])
          c.dispatchEvent(
            new PointerEvent(type, {
              bubbles: true,
              clientX: x,
              clientY: y,
              pointerId: 9,
              pointerType: "mouse",
              button: 0,
              buttons: type === "pointerup" ? 0 : 1,
              isPrimary: true,
            }),
          );
      }),
      b.evaluate(() => {
        audit.studio.setTool("shape");
        audit.studio.setShape({ shapeKind: "line" });
        const c = document.getElementById("art");
        for (const [type, x, y] of [
          ["pointerdown", 350, 400],
          ["pointerup", 350.5, 400],
        ])
          c.dispatchEvent(
            new PointerEvent(type, {
              bubbles: true,
              clientX: x,
              clientY: y,
              pointerId: 10,
              pointerType: "mouse",
              button: 0,
              buttons: type === "pointerup" ? 0 : 1,
              isPrimary: true,
            }),
          );
      }),
    ]);
    await waitEqual();
    const expected = await a.evaluate(() => audit.scene());
    const duplicate = Array.from(Y.encodeStateAsUpdate(server));
    await b.evaluate((bytes) => {
      transport.receive(bytes);
      transport.receive(bytes);
    }, duplicate);
    assert.equal(await b.evaluate(() => audit.scene()), expected);
    // Explicit network rejection: local work survives reload and reaches the peer on reconnect.
    rejectUpdates.add(a);
    await a.evaluate(() => {
      audit.studio.setTool("shape");
      const c = document.getElementById("art");
      for (const [type, x, y] of [
        ["pointerdown", 250, 450],
        ["pointerup", 310, 490],
      ])
        c.dispatchEvent(
          new PointerEvent(type, {
            bubbles: true,
            clientX: x,
            clientY: y,
            pointerId: 11,
            pointerType: "mouse",
            button: 0,
            buttons: type === "pointerup" ? 0 : 1,
            isPrimary: true,
          }),
        );
    });
    const offline = await a.evaluate(() => audit.scene());
    await a.evaluate(() => audit.studio.flushSync());
    await a.evaluate(() => audit.studio.internals.persistence.flush());
    assert.notEqual(await b.evaluate(() => audit.scene()), offline);
    rejectUpdates.delete(a);
    await a.reload();
    await a.waitForFunction(() => audit.studio.getState().status === "ready");
    await waitEqual();
    assert.equal(await a.evaluate(() => audit.scene()), offline);
    // Bad files must not modify either client or erase previously stored images.
    for (const file of ["not-image", "corrupt", "too-large"]) {
      const before = await a.evaluate(() => audit.scene());
      await a.evaluate(async (kind) => {
        const f =
          kind === "not-image"
            ? new File(["no"], "bad.txt", { type: "text/plain" })
            : kind === "corrupt"
              ? new File(["bad-png"], "bad.png", { type: "image/png" })
              : new File([new Uint8Array(20 * 1024 * 1024 + 1)], "big.png", { type: "image/png" });
        await audit.studio.importImage(f);
      }, file);
      assert.equal(await a.evaluate(() => audit.scene()), before);
      assert.ok(await a.evaluate(() => audit.studio.getState().toolNotice));
    }
    // Viewport resize must release superseded active/reference textures, not accumulate them.
    const beforeResize = await a.evaluate(() => audit.gpu());
    for (const width of [1200, 1500, 1440]) {
      await a.setViewportSize({ width, height: 900 });
      await a.evaluate(async () => {
        await audit.studio.internals.renderer.whenIdle();
      });
    }
    const afterResize = await a.evaluate(() => audit.gpu());
    assert.deepEqual(
      afterResize,
      beforeResize,
      "GPU resource count must stay stable across resize",
    );
    await a.screenshot({ path: artifacts + "/" + name + "-reference.png" });
    await waitEqual();
    assert.deepEqual(errors, []);
    const closeA = await a.evaluate(() => audit.close()),
      closeB = await b.evaluate(() => audit.close());
    assert.deepEqual(closeA, { textures: 0, framebuffers: 0 });
    assert.deepEqual(closeB, { textures: 0, framebuffers: 0 });
    results.push({
      browser: name,
      version: browser.version(),
      imageOps,
      logicalSelection: 1,
      referenceAfterDone: true,
      opacitySynced: true,
      exportClipped: true,
      transformsReuseBytes: true,
      concurrentUpdates: true,
      duplicateDelivery: true,
      offlineReloadRecovery: true,
      rejectedImports: 3,
      gpuBeforeResize: beforeResize,
      gpuAfterResize: afterResize,
      gpuAfterDispose: closeA,
      acceptedUpdates: accepted,
      transport: "in-memory HTTP/room event adapter; not MongoDB/Redis/Fly evidence",
    });
  } finally {
    pages.clear();
    for (const c of contexts) await c.close();
    await browser.close();
    server.destroy();
  }
}
writeFileSync(artifacts + "/image-results.json", JSON.stringify(results, null, 2));
console.log(JSON.stringify({ artifacts, results }, null, 2));
