/** Service-free Chromium clipboard check. Bundles current source in memory; every page
 * request is fulfilled locally. No Next server, DB, Redis, env files or outbound requests.
 * Uses the native browser Clipboard API, real Studio and real Yjs document transactions.
 */
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chromium } from "@playwright/test";
import { build } from "vite";

const root = resolve(import.meta.dirname, "..");
const entryId = resolve(root, "clipboard-check.entry.ts");
const origin = "https://clipboard.canvastogether.test";
const entry = `
import * as engine from "@drawtogether/engine";
import { Studio } from "@/lib/drawing/studio";
import { clipboard, clipToken } from "@/lib/drawing/clipboard";
const attempts = [];
const nativeWrite = navigator.clipboard.writeText.bind(navigator.clipboard);
navigator.clipboard.writeText = (text) => {
  const attempt = { text, active: navigator.userActivation.isActive, status: "pending" };
  attempts.push(attempt);
  return nativeWrite(text).then(() => { attempt.status = "fulfilled"; }, error => {
    attempt.status = "rejected"; attempt.error = error.name; attempt.message = error.message; throw error;
  });
};
function make(id, color) {
  const store = engine.createDocStore();
  store.initialize({ width: 800, height: 600, background: { color: 0xffffff, transparent: false }, createdAt: 1 }, { name: "Layer 1", createdBy: "u1" });
  const layer = store.layerIds()[0];
  const op = engine.lassoFillOp([10, 10, 30, 10, 30, 30], color, "u1");
  store.transact("local", tx => tx.addOp(layer, op));
  const studio = new Studio({ project: { id, role: "owner", canvasWidth: 800, canvasHeight: 600 }, userId: "u1", serverSave: false });
  Object.assign(studio, { engine, store, renderer: { camera: { scale: 1 }, renderOps: async () => null, whenIdle: async () => {} }, session: {
    parts: [{ layerId: layer, ids: new Set([op.id]), image: false, preview: null }],
    base: { x: 10, y: 10, w: 20, h: 20 }, m: [1, 0, 0, 1, 0, 0], history: []
  } });
  Object.assign(studio.getState(), { tool: "select", activeLayerId: layer, layers: store.layers() });
  return { studio, store, layer };
}
const a = make("a", 0), b = make("b", 0xff0000);
const api = window.clipboardCheck = { a, b, clipboard, clipToken, attempts, results: [], errors: [] };
for (const [id, h] of [["copy-a", a], ["copy-b", b]]) {
  document.getElementById(id).onclick = () => { void h.studio.copySelection().then(value => api.results.push({ id, value })).catch(error => api.errors.push(String(error))); };
}
document.addEventListener("paste", event => {
  api.paste = { text: event.clipboardData.getData("text/plain"), handled: a.studio.pasteFromSystem(event.clipboardData.getData("text/plain"), false) };
  if (api.paste.handled) event.preventDefault();
});
// Page-script execution, not Playwright evaluate() (which can grant a synthetic gesture).
if (location.search === "?without-activation") {
  void a.studio.copySelection().then(value => api.results.push({ id: "automatic", value }));
}
`;

const result = await build({
  configFile: false,
  envFile: false,
  root,
  publicDir: false,
  logLevel: "error",
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  resolve: { alias: { "@": root } },
  plugins: [
    {
      name: "clipboard-check-entry",
      resolveId: (id) => (id === entryId ? "\0clipboard-check.ts" : undefined),
      load: (id) => (id === "\0clipboard-check.ts" ? entry : undefined),
    },
  ],
  build: {
    write: false,
    minify: false,
    lib: { entry: entryId, name: "ClipboardCheck", formats: ["iife"] },
    rolldownOptions: { output: { codeSplitting: false } },
  },
});
const output = Array.isArray(result) ? result[0].output : result.output;
const code = output.find((asset) => asset.type === "chunk").code;
const browser = await chromium.launch({ headless: true });
const reports = [];
try {
  console.log(
    `Chromium ${browser.version()}; route-intercepted HTTPS origin; native clipboard; no services`,
  );
  async function pageWithPermissions(activationOnly = false) {
    const context = await browser.newContext({ serviceWorkers: "block" });
    await context.route("**/*", (route) => {
      assert.equal(new URL(route.request().url()).origin, origin, "unexpected network request");
      if (new URL(route.request().url()).pathname === "/clipboard-bundle.js") {
        return route.fulfill({ contentType: "application/javascript", body: code });
      }
      return route.fulfill({
        contentType: "text/html",
        body: '<button id="copy-a">Copy A</button><button id="copy-b">Copy B</button><input id="paste" autofocus><script src="/clipboard-bundle.js"></script>',
      });
    });
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const cdp = await context.newCDPSession(page);
    const { targetInfo } = await cdp.send("Target.getTargetInfo");
    const permission = (name, setting, extra = {}) =>
      cdp.send("Browser.setPermission", {
        permission: { name, ...extra },
        setting,
        origin,
        browserContextId: targetInfo.browserContextId,
      });
    if (activationOnly) {
      await permission("clipboard-write", "denied", { allowWithoutSanitization: true });
      await permission("clipboard-write", "granted", { allowWithoutSanitization: false });
    }
    await page.bringToFront();
    await page.goto(origin + (activationOnly ? "?without-activation" : ""));
    assert.deepEqual(errors, [], "browser bundle initialization errors");
    await page.waitForFunction(() => !!window.clipboardCheck);
    return { context, page, permission, errors };
  }

  const first = await pageWithPermissions();
  try {
    await first.context.grantPermissions(["clipboard-read", "clipboard-write"], { origin });
    await first.page.click("#copy-a");
    await first.page.waitForFunction(
      () => window.clipboardCheck.results.length || window.clipboardCheck.errors.length,
    );
    console.log(
      "First native copy:",
      await first.page.evaluate(() => ({
        results: window.clipboardCheck.results,
        errors: window.clipboardCheck.errors,
        attempts: window.clipboardCheck.attempts,
      })),
    );
    await first.page.waitForFunction(
      () => window.clipboardCheck.attempts[0]?.status === "fulfilled",
    );
    const old = await first.page.evaluate(async () => ({
      marker: await navigator.clipboard.readText(),
      clip: window.clipboardCheck.clipboard.get().id,
      confirmed: window.clipboardCheck.clipboard.onSystem(window.clipboardCheck.clipboard.get()),
      active: window.clipboardCheck.attempts[0].active,
    }));
    assert.equal(old.confirmed, true);
    assert.equal(old.active, true);
    assert.equal(old.marker, `canvastogether-selection:${old.clip}`);
    await first.permission("clipboard-write", "denied", { allowWithoutSanitization: false });
    await first.permission("clipboard-write", "denied", { allowWithoutSanitization: true });
    await first.page.click("#copy-b");
    await first.page.waitForFunction(
      () => window.clipboardCheck.attempts[1]?.status === "rejected",
    );
    const rejected = await first.page.evaluate(() => ({
      ...window.clipboardCheck.attempts[1],
      clip: window.clipboardCheck.clipboard.get().id,
      confirmed: window.clipboardCheck.clipboard.onSystem(window.clipboardCheck.clipboard.get()),
    }));
    assert.notEqual(rejected.clip, old.clip);
    assert.equal(rejected.confirmed, false);
    assert.equal(rejected.error, "NotAllowedError");
    await first.page.click("#paste");
    await first.page.keyboard.press(process.platform === "darwin" ? "Meta+v" : "Control+v");
    await first.page.waitForFunction(
      () => window.clipboardCheck.a.store.ops(window.clipboardCheck.a.layer).length === 2,
    );
    const pasted = await first.page.evaluate(() => {
      const api = window.clipboardCheck;
      return {
        ...api.paste,
        color: api.a.store.ops(api.a.layer).at(-1).fill.color,
        errors: api.errors,
      };
    });
    assert.equal(pasted.handled, true);
    assert.equal(pasted.text, old.marker);
    assert.equal(pasted.color, 0xff0000);
    assert.deepEqual(pasted.errors, []);
    assert.deepEqual(first.errors, []);
    reports.push({
      case: "A native write succeeds; B native write denied; keyboard paste on A commits B artwork",
      status: "PASS",
      old,
      rejected,
      pasted,
    });
    console.log("PASS: native A-success / B-denial / keyboard paste on A commits B artwork");
  } finally {
    await first.context.close();
  }

  const second = await pageWithPermissions(true);
  try {
    // The bundle copied during document load, before any evaluate/click can grant a gesture.
    await second.page.waitForFunction(
      () => window.clipboardCheck.attempts[0]?.status !== "pending",
    );
    const withoutActivation = await second.page.evaluate(() => ({
      ...window.clipboardCheck.attempts[0],
      hasClip: !!window.clipboardCheck.clipboard.get(),
    }));
    assert.equal(withoutActivation.active, false);
    assert.equal(withoutActivation.hasClip, true);
    assert.equal(withoutActivation.status, "rejected");
    await second.page.click("#copy-b");
    await second.page.waitForFunction(
      () => window.clipboardCheck.attempts[1]?.status !== "pending",
    );
    const withActivation = await second.page.evaluate(() => ({
      ...window.clipboardCheck.attempts[1],
      confirmed: window.clipboardCheck.clipboard.onSystem(window.clipboardCheck.clipboard.get()),
    }));
    assert.equal(withActivation.active, true);
    assert.equal(withActivation.status, "fulfilled");
    assert.equal(withActivation.confirmed, true);
    assert.deepEqual(second.errors, []);
    reports.push({
      case: "Native Clipboard API requires activation without background-write permission; app clip survives denial",
      status: "PASS",
      withoutActivation,
      withActivation,
    });
  } finally {
    await second.context.close();
  }
  console.log(JSON.stringify(reports, null, 2));
} finally {
  await browser.close();
}
