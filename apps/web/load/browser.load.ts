/**
 * A real browser in a full room: you (the host, in a real Chromium, WebKit or Firefox page,
 * on an emulated phone, tablet or desktop, optionally with a slowed-down CPU) and 15 bots on
 * the same shared canvas, DRAWERS of them drawing non-stop (live strokes every 90 ms, a
 * canvas update per stroke) while you draw too. Measures the page: frame rate, frame times,
 * long tasks, memory, and whether everyone's strokes arrived.
 *
 *   BROWSERS=chromium,webkit,firefox  PROFILES=desktop,phone-mid,phone-low,...
 *
 * See load/README.md. Results go to LOAD_OUT.
 */
import { writeFileSync } from "node:fs";
import { Worker } from "node:worker_threads";
import { chromium, devices, firefox, webkit, type BrowserType } from "@playwright/test";
import { afterAll, beforeAll, it } from "vitest";
import {
  BotCanvas,
  makeBots,
  penPath,
  round,
  setupRoom,
  sleep,
  startEnv,
  type Env,
} from "./harness";

const DRAWERS = Number(process.env.DRAWERS ?? 15);
const DURATION = Number(process.env.DURATION ?? 15);
const OUT = process.env.LOAD_OUT;
const BROWSERS = (process.env.BROWSERS ?? "chromium").split(",");
const PROFILES = (process.env.PROFILES ?? "desktop").split(",");
/** Headless browsers draw WebGL in software; GPU=1 asks Chromium for the real GPU. */
const GPU = process.env.GPU === "1";
/** shared: everyone on one canvas; side-by-side: everyone on their own (you see previews). */
const ROOM_MODE = process.env.ROOM_MODE ?? "shared";

type Profile = {
  device: (typeof devices)[string];
  /** Chromium only: CPU slowdown (4: a mid phone, 6: a low-end phone). */
  cpu?: number;
};
const PROFILE: Record<string, Profile> = {
  desktop: { device: devices["Desktop Chrome"] },
  laptop: { device: { ...devices["Desktop Chrome"], viewport: { width: 1366, height: 768 } } },
  "phone-mid": { device: devices["Pixel 7"], cpu: 4 },
  "phone-low": { device: { ...devices["Galaxy S8"], deviceScaleFactor: 3 }, cpu: 6 },
  iphone: { device: devices["iPhone 15"] },
  ipad: { device: devices["iPad Pro 11 landscape"] },
};
const ENGINES: Record<string, BrowserType> = { chromium, webkit, firefox };

let env: Env;
beforeAll(async () => {
  env = await startEnv();
});
afterAll(async () => {
  await env?.stop();
});

/** In-page: frame times, long tasks and memory, from the moment `start` runs. */
const PERF_INIT = () => {
  const w = window as unknown as Record<string, unknown>;
  const st = { on: false, frames: [] as number[], long: [] as number[], last: 0 };
  w.__perf = st;
  const loop = (t: number) => {
    if (st.on && st.last) st.frames.push(t - st.last);
    st.last = t;
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
  try {
    new PerformanceObserver((l) => {
      if (st.on) for (const e of l.getEntries()) st.long.push(e.duration);
    }).observe({ type: "longtask", buffered: false });
  } catch {
    /* no long task timing (WebKit, Firefox) */
  }
};

it("browser", async () => {
  const results: Record<string, unknown>[] = [];
  for (const engineName of BROWSERS) {
    for (const profileName of PROFILES) {
      const profile = PROFILE[profileName];
      if (engineName !== "chromium" && profile.cpu) continue; // CPU slowdown is Chromium only
      if (engineName === "firefox" && profile.device.isMobile) continue; // no mobile emulation
      const people = await makeBots(env, 16, `${engineName}-${profileName}-`);
      const room = await setupRoom(env, people, ROOM_MODE, {
        canvasWidth: 1920,
        canvasHeight: 1080,
      });
      const bots = people.slice(1, 1 + DRAWERS);
      const drawers = await Promise.all(
        bots.map(async (p, i) => {
          const canvasId =
            ROOM_MODE === "shared"
              ? room.participants[0].canvasId!
              : room.participants.find((x) => x.userId === p.id)!.canvasId!;
          const canvas = await BotCanvas.open(env, p, canvasId);
          const strokes = Array.from({ length: Math.ceil(DURATION / 2) + 3 }, (_, n) => {
            const path = penPath(
              136,
              160 + (i % 5) * 340,
              160 + Math.floor(i / 5) * 280,
              i * 31 + n,
            );
            return {
              strokeId: `${engineName}${i}s${n}`,
              slices: Array.from({ length: 17 }, (_, q) => path.slice(q * 24, q * 24 + 24)),
              update: Buffer.from(canvas.stroke(path, 0x2f6bff + i * 4000)).toString("base64"),
            };
          });
          return { roomId: room.id, userId: p.id, cookie: p.cookie, canvasId, strokes };
        }),
      );

      const browser = await ENGINES[engineName].launch(
        engineName === "chromium" && GPU
          ? { args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"] }
          : {},
      );
      const { defaultBrowserType: _ignored, ...device } =
        profile.device as typeof profile.device & {
          defaultBrowserType?: string;
        };
      void _ignored;
      const context = await browser.newContext(
        engineName === "firefox" ? { viewport: device.viewport } : device,
      );
      await context.addCookies([
        {
          name: "authjs.session-token",
          value: people[0].cookie,
          url: env.base,
          httpOnly: true,
          sameSite: "Lax",
        },
      ]);
      const page = await context.newPage();
      await page.addInitScript(PERF_INIT);
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(e.message.slice(0, 120)));
      page.on("response", (res) => {
        if (res.status() >= 400) errors.push(`HTTP ${res.status()} ${new URL(res.url()).pathname}`);
      });
      page.on("console", (m) => {
        if (m.type() === "error" || /context lost|CONTEXT_LOST/i.test(m.text()))
          errors.push(m.text().slice(0, 120));
      });
      const tLoad = performance.now();
      await page.goto(`${env.base}/room/${room.code}`);
      await page
        .getByTestId("workspace")
        .and(page.locator('[data-status="ready"]'))
        .waitFor({ timeout: 60_000 });
      const readyMs = performance.now() - tLoad;
      const gl = await page.evaluate(() => {
        const c = document.createElement("canvas").getContext("webgl2");
        if (!c) return { webgl2: false, renderer: "none" };
        const ext = c.getExtension("WEBGL_debug_renderer_info");
        return {
          webgl2: true,
          renderer: String(
            ext ? c.getParameter(ext.UNMASKED_RENDERER_WEBGL) : c.getParameter(c.RENDERER),
          ),
        };
      });
      const prof =
        process.env.PAGE_PROFILE && engineName === "chromium"
          ? await context.newCDPSession(page)
          : null;
      if (prof) {
        await prof.send("Profiler.enable");
        await prof.send("Profiler.setSamplingInterval", { interval: 500 });
        await prof.send("Profiler.start");
      }
      if (profile.cpu) {
        const cdp = await context.newCDPSession(page);
        await cdp.send("Emulation.setCPUThrottlingRate", { rate: profile.cpu });
      }
      await sleep(1500);
      await page.evaluate(() => {
        const st = (window as unknown as { __perf: { on: boolean } }).__perf;
        st.on = true;
      });
      const heap0 = await page.evaluate(
        () =>
          (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory
            ?.usedJSHeapSize ?? 0,
      );

      // The bots draw (one load thread); you draw a few strokes of your own meanwhile.
      const abs = () => performance.timeOrigin + performance.now();
      const startAt = abs() + 300;
      const endAt = startAt + DURATION * 1000;
      const worker = new Worker(new URL("./worker.mjs", import.meta.url), {
        workerData: { base: env.base, drawers, listeners: [], startAt, endAt },
      });
      const botsDone = new Promise((r) => worker.once("message", r));
      const box = await page.getByTestId("artboard").boundingBox();
      const mine: number[] = [];
      if (box) {
        for (let s = 0; s < 4; s++) {
          await sleep(DURATION * 180);
          const x0 = box.x + box.width * 0.3;
          const y0 = box.y + box.height * (0.3 + s * 0.12);
          const t0 = performance.now();
          await page.mouse.move(x0, y0);
          await page.mouse.down();
          for (let i = 1; i <= 30; i++)
            await page.mouse.move(x0 + i * 6, y0 + Math.sin(i / 4) * 18);
          await page.mouse.up();
          mine.push(performance.now() - t0);
        }
      }
      await botsDone;
      if (prof) {
        const { profile: cpu } = await prof.send("Profiler.stop");
        writeFileSync(
          `${process.env.PAGE_PROFILE}-${engineName}-${profileName}.cpuprofile`,
          JSON.stringify(cpu),
        );
      }
      await sleep(1500);
      const perf = await page.evaluate(() => {
        const st = (
          window as unknown as { __perf: { on: boolean; frames: number[]; long: number[] } }
        ).__perf;
        st.on = false;
        const f = [...st.frames].sort((a, b) => a - b);
        const q = (p: number) => f[Math.min(f.length - 1, Math.floor(p * f.length))] ?? 0;
        const total = st.frames.reduce((s, v) => s + v, 0);
        return {
          fps: f.length ? Math.round((f.length / total) * 1000 * 10) / 10 : 0,
          frameP50: Math.round(q(0.5) * 10) / 10,
          frameP95: Math.round(q(0.95) * 10) / 10,
          frameMax: Math.round((f.at(-1) ?? 0) * 10) / 10,
          slowFramesPct: f.length
            ? Math.round((f.filter((v) => v > 50).length / f.length) * 1000) / 10
            : 0,
          longTasks: st.long.length,
          longTaskMs: Math.round(st.long.reduce((s, v) => s + v, 0)),
          heapMb: Math.round(
            ((performance as unknown as { memory?: { usedJSHeapSize: number } }).memory
              ?.usedJSHeapSize ?? 0) / 1048576,
          ),
        };
      });
      const shot = process.env.LOAD_SHOTS
        ? `${process.env.LOAD_SHOTS}/${engineName}-${profileName}.png`
        : null;
      if (shot) await page.screenshot({ path: shot });
      const glContexts = await page.evaluate(() => document.querySelectorAll("canvas").length);
      results.push({
        engine: engineName,
        mode: ROOM_MODE,
        canvases: glContexts,
        profile: profileName,
        viewport: device.viewport,
        dpr: device.deviceScaleFactor,
        cpuSlowdown: profile.cpu ?? 1,
        gl,
        readyMs: round(readyMs),
        myStrokeMs: mine.map((v) => round(v)),
        heapStartMb: Math.round(heap0 / 1048576),
        ...perf,
        errors: [...new Set(errors)].slice(0, 5),
      });
      console.log(JSON.stringify(results.at(-1)));
      await context.close();
      await browser.close();
    }
  }
  const out = { drawers: DRAWERS, seconds: DURATION, results };
  if (OUT) writeFileSync(OUT, JSON.stringify(out, null, 2));
});
