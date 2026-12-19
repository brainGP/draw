/** Real admin presentation, synthetic DTOs, no auth/DB/service claims. Output stays in /tmp. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync, readdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
const repo = resolve(import.meta.dirname, "../../..");
const require = createRequire(repo + "/package.json");
const { build } = await import(require.resolve("vite"));
const { compile } = await import(require.resolve("@tailwindcss/node"));
const { Scanner } = require("@tailwindcss/oxide");
const { chromium, firefox, webkit } = require("@playwright/test");
const artifacts = mkdtempSync(join(tmpdir(), "canvastogether-admin-"));
function sources(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? sources(join(dir, e.name))
      : /\.tsx?$/.test(e.name)
        ? [{ content: readFileSync(join(dir, e.name), "utf8"), extension: "tsx" }]
        : [],
  );
}
const css = (
  await compile(readFileSync(repo + "/apps/web/app/globals.css", "utf8"), {
    base: repo + "/apps/web/app",
    onDependency() {},
  })
).build(
  new Scanner({ sources: [] }).scanFiles([
    ...sources(repo + "/apps/admin/components"),
    ...sources(repo + "/apps/web/components/ui"),
  ]),
);
const entry = `
import React from 'react';import {createRoot} from 'react-dom/client';
import {AdminDashboard} from '@admin/components/admin-dashboard';
const section=new URLSearchParams(location.search).get('section')||'overview';
const view={section,actorId:'aaaaaaaaaaaaaaaaaaaaaaaa',observedAt:'2026-12-19T00:00:00.000Z',columns:[],rows:[],metrics:[],notices:['Synthetic presentation fixture. No live data or provider connectivity is asserted.'],next:null};
if(section==='overview')view.metrics=['Accounts','Canvases','Rooms','Subscriptions'].map(label=>({label,value:'124',hint:'Estimated fixture total'}));
if(['users','canvases','rooms','billing'].includes(section)){
view.columns=['Record / ID','Owner','Status','Lifecycle','Created (UTC)','Follow-up'];
view.rows=Array.from({length:24},(_,i)=>({id:String(i).padStart(24,'0'),label:i===0?'<script>bad()</script>':'Example record '+i,values:['p•••@example.com','Free','Active','2026-12-19 UTC','None recorded'],links:section==='users'?[{label:'Activity',href:'/?section=activity&id='+'a'.repeat(24)}]:section==='billing'?[{label:'Refunds',href:'/?section=refunds&id='+'a'.repeat(24)}]:[]}));view.next='bbbbbbbbbbbbbbbbbbbbbbbb';}
if(section==='users'&&new URLSearchParams(location.search).get('id'))view.editor={id:'a'.repeat(24),name:'Fixture Artist',username:'fixture_artist',updatedAt:'2026-12-19T00:00:00.000Z'};
if(section==='services')view.metrics=[{label:'Fly.io',value:'Not configured',hint:'Synthetic fixture'},{label:'Upstash monthly billing',value:'1.25',hint:'Synthetic provider billing value'}];
if(section==='refunds'&&new URLSearchParams(location.search).get('id')){view.columns=['Provider record','Status','Amount'];view.rows=[{id:'adj_fixture',label:'Refund fixture',values:['pending_approval','USD 5.00 (500 minor units)']}];}
if(section==='activity'){view.columns=['Activity record','Account ID','Canvas ID','Last opened (UTC)'];view.rows=[{id:'fixture',label:'Canvas opened',values:['a'.repeat(24),'b'.repeat(24),'2026-12-19 UTC']}];}
createRoot(document.getElementById('root')).render(React.createElement(AdminDashboard,{view}));
window.fixtureReady=true;
`;
const built = await build({
  root: repo + "/apps/admin",
  configFile: false,
  envDir: false,
  publicDir: false,
  logLevel: "error",
  resolve: { alias: { "@admin": repo + "/apps/admin", "@": repo + "/apps/web" } },
  define: { "process.env.NODE_ENV": JSON.stringify("production"), "process.env": "{}" },
  plugins: [
    {
      name: "admin-fixture",
      resolveId: (id) =>
        id === repo + "/apps/admin/admin-fixture.tsx" ? "\0admin-fixture" : undefined,
      load: (id) => (id === "\0admin-fixture" ? entry : undefined),
    },
  ],
  build: {
    write: false,
    minify: false,
    lib: { entry: repo + "/apps/admin/admin-fixture.tsx", name: "AdminCheck", formats: ["iife"] },
    rolldownOptions: { output: { codeSplitting: false } },
  },
});
const output = Array.isArray(built) ? built[0].output : built.output;
const js = output.find((item) => item.type === "chunk").code;
const results = [];
for (const [name, type] of Object.entries({ chromium, firefox, webkit })) {
  const browser = await type.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (error) => {
      errors.push(error.message);
      console.error(name, error.stack);
    });
    const commands = [];
    let failProfile = true;
    await page.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      assert.equal(url.origin, "https://admin.canvastogether.test", "No external requests");
      if (url.pathname === "/api/admin/actions") {
        const command = route.request().postDataJSON();
        commands.push(command);
        const fail = command.action === "profile.update" && failProfile;
        if (fail) failProfile = false;
        await route.fulfill({
          status: fail ? 500 : 200,
          contentType: "application/json",
          body: JSON.stringify(
            fail
              ? {
                  error: {
                    message: "Synthetic interrupted confirmation; retry the same operation.",
                  },
                }
              : {
                  operationId: command.operationId,
                  action: command.action,
                  targetId: command.targetId,
                  changed: true,
                  revokedSessions: 2,
                  providerState: "submitted",
                },
          ),
        });
        return;
      }
      await route.fulfill(
        url.pathname === "/bundle.js"
          ? { contentType: "text/javascript", body: js }
          : {
              contentType: "text/html",
              body: `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style><body><div id="root"></div><script src="/bundle.js"></script></body></html>`,
            },
      );
    });
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("https://admin.canvastogether.test/");
      await page.getByRole("heading", { name: "Overview", exact: true }).waitFor();
      assert.equal(
        await page.getByRole("navigation", { name: "Admin sections" }).getByRole("link").count(),
        12,
      );
      await page.getByRole("navigation").getByRole("link", { name: "Users", exact: true }).click();
      await page.getByRole("heading", { name: "Users", exact: true }).waitFor();
      assert.equal(await page.locator("tbody tr").count(), 24);
      assert.equal(await page.locator("script").count(), 1, "Record names remain escaped");
      const overflow = await page.evaluate(() => ({
        page: document.documentElement.scrollWidth,
        viewport: innerWidth,
        table: document.querySelector('[role="region"]').scrollWidth,
      }));
      assert.ok(
        overflow.page <= width + 1,
        `No page overflow at ${width}: ${JSON.stringify(overflow)}`,
      );
      if (width === 390)
        assert.ok(overflow.table > width, "Wide tables scroll inside their region");
      await page.getByLabel("Find a record by ID", { exact: true }).fill("a".repeat(24));
      await page.getByRole("button", { name: "Find record" }).click();
      await page.waitForURL(/id=a{24}/);
      const selectedUrl = page.url();
      const edit = page.getByRole("form", { name: "Edit profile", exact: true });
      await edit.getByLabel("Display name", { exact: true }).fill("Updated Fixture");
      await edit.getByLabel("Reason", { exact: false }).fill("Browser fixture profile correction");
      await edit.getByLabel("Type the target ID to confirm").fill("a".repeat(24));
      failProfile = true;
      const start = commands.length;
      await edit.getByRole("button", { name: "Save profile", exact: true }).click();
      await edit.getByRole("alert").waitFor();
      await edit.getByRole("button", { name: "Save profile", exact: true }).click();
      await edit.getByRole("status").waitFor();
      assert.equal(
        commands[start].operationId,
        commands[start + 1].operationId,
        "Ambiguous retry preserves operation identity",
      );
      assert.deepEqual(commands[start], commands[start + 1], "Retry payload is unchanged");
      assert.equal(
        await page
          .getByRole("form", { name: "Revoke existing sessions", exact: true })
          .getByRole("button", { name: "Revoke existing sessions", exact: true })
          .isDisabled(),
        true,
        "Successful command locks sibling forms until reload",
      );
      await page.goto(selectedUrl);
      const revoke = page.getByRole("form", { name: "Revoke existing sessions", exact: true });
      await revoke
        .getByLabel("Reason", { exact: false })
        .fill("Browser fixture session revocation");
      await revoke.getByLabel("Type the target ID to confirm").fill("a".repeat(24));
      await revoke.getByRole("button", { name: "Revoke existing sessions", exact: true }).click();
      await revoke.getByRole("status").waitFor();
      assert.equal(commands.at(-1).action, "sessions.revoke");
      await page.goto(selectedUrl);
      const refund = page.getByRole("form", { name: "Request full Paddle refund", exact: true });
      await refund
        .getByLabel("Paddle subscription ID (sub_)", { exact: true })
        .fill("sub_" + "b".repeat(26));
      await refund
        .getByLabel("Completed transaction ID (txn_)", { exact: true })
        .fill("txn_" + "c".repeat(26));
      await refund.getByLabel("Full total in minor units (integer)", { exact: true }).fill("500");
      await refund.getByLabel("Currency (e.g. USD)", { exact: true }).fill("USD");
      await refund
        .getByLabel("Separately type:", { exact: false })
        .fill("REFUND txn_" + "c".repeat(26) + " USD 500");
      await refund
        .getByLabel("Reason", { exact: false })
        .fill("Browser fixture full refund request");
      await refund.getByLabel("Type the target ID to confirm").fill("a".repeat(24));
      await refund.getByRole("button", { name: "Request full Paddle refund", exact: true }).click();
      await refund.getByRole("status").waitFor();
      assert.equal(
        commands.at(-1).financialConfirmation,
        "REFUND txn_" + "c".repeat(26) + " USD 500",
      );
      assert.match(await refund.getByRole("status").textContent(), /submitted/);
      await page.goto(selectedUrl);
      await page.screenshot({ path: join(artifacts, `${name}-${width}.png`), fullPage: true });
      await page
        .getByRole("region", { name: "Users records" })
        .getByRole("link", { name: "Activity", exact: true })
        .first()
        .click();
      await page.getByRole("heading", { name: "Activity", exact: true }).waitFor();
      await page.getByRole("rowheader", { name: /^Canvas opened/ }).waitFor();
      await page
        .getByRole("navigation")
        .getByRole("link", { name: "Services", exact: true })
        .click();
      await page.getByRole("heading", { name: "Services", exact: true }).waitFor();
      await page.getByText("Upstash monthly billing", { exact: true }).waitFor();
      await page
        .getByRole("navigation")
        .getByRole("link", { name: "Billing", exact: true })
        .click();
      await page
        .getByRole("region", { name: "Billing records" })
        .getByRole("link", { name: "Refunds", exact: true })
        .first()
        .click();
      await page.getByRole("heading", { name: "Refunds", exact: true }).waitFor();
      await page.getByText("pending_approval", { exact: true }).waitFor();
      assert.equal(
        await page.getByRole("button", { name: /approve|refund|cancel/i }).count(),
        0,
        "No money-moving controls",
      );
      assert.ok(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        "New observation views do not overflow",
      );
      await page.screenshot({
        path: join(artifacts, `${name}-${width}-refunds.png`),
        fullPage: true,
      });
    }
    assert.deepEqual(errors, []);
    results.push({
      browser: name,
      version: browser.version(),
      status: "PASS",
      profiles: [1440, 390],
      evidence:
        "presentation + fake action retry/confirmation; no OAuth/database/provider validation",
    });
  } finally {
    await browser.close();
  }
}
writeFileSync(join(artifacts, "results.json"), JSON.stringify(results, null, 2));
console.log(JSON.stringify({ artifacts, results }, null, 2));
