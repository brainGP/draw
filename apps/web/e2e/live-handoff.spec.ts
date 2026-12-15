import { readFileSync } from "node:fs";
import type { Browser, Page } from "@playwright/test";
import { expect, test, type Seeded } from "./fixtures";
import { STATE_FILE } from "./global-setup";

/**
 * Live strokes between two people, frame by frame: the preview of a friend's stroke in
 * progress follows the line their brush draws, hands over to the saved stroke without a gap
 * or a second copy, and goes at once when they discard it. Production build, real (in-memory)
 * replica set and Redis, as in rooms.spec.ts.
 */
test.describe.configure({ mode: "serial" });
test.skip(({ browserName }) => browserName !== "chromium", "two-person flows run in Chromium");
test.setTimeout(120_000);

type Person = { page: Page; close: () => Promise<void> };
type Frame = { t: number; ink: number[]; ops: number };

/**
 * Records live events received (with time) on every page, from the room stream and from the
 * realtime socket (which sends others' strokes in progress straight to it); installed before
 * the app loads. `via` says which.
 */
const RECORD = () => {
  const live: unknown[] = [];
  (window as unknown as { __live: unknown[] }).__live = live;
  const ES = window.EventSource;
  window.EventSource = class extends ES {
    constructor(u: string | URL, o?: EventSourceInit) {
      super(u, o);
      this.addEventListener("live", (m) => {
        const d = JSON.parse((m as MessageEvent).data);
        live.push({ t: performance.now(), strokeId: d.strokeId, seq: d.seq, via: "stream" });
      });
    }
  } as typeof EventSource;
  const WS = window.WebSocket;
  window.WebSocket = class extends WS {
    constructor(u: string | URL, p?: string | string[]) {
      super(u, p);
      this.addEventListener("message", (m) => {
        try {
          const f = JSON.parse(String(m.data));
          if (f.t === "live")
            live.push({
              t: performance.now(),
              strokeId: f.d.strokeId,
              seq: f.d.seq,
              via: "socket",
            });
        } catch {
          /* not ours */
        }
      });
    }
  } as typeof WebSocket;
};

async function person(
  browser: Browser,
  user: Seeded,
  signIn: (p: Page, u: Seeded) => Promise<void>,
) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 1,
  });
  await context.addInitScript(RECORD);
  const page = await context.newPage();
  await signIn(page, user);
  return { page, close: () => context.close() } satisfies Person;
}

async function togetherRoom(a: Page, b: Page) {
  await a.goto("/canvas");
  await a.getByTestId("start-shared").click();
  await a.getByRole("button", { name: "Create room" }).click();
  await a.waitForURL(/\/room\/[A-Z0-9]{8}$/);
  const code = a.url().split("/room/")[1];
  await b.goto("/canvas");
  const typed = `${code.slice(0, 4)}-${code.slice(4)}`.toLowerCase();
  const field = b.getByLabel("Have a code?");
  await expect(async () => {
    await field.fill(typed);
    await expect(field).toHaveValue(typed.toUpperCase(), { timeout: 500 });
  }).toPass();
  await b.getByRole("button", { name: "Join", exact: true }).click();
  await b.waitForURL(new RegExp(`/room/${code}$`));
  await expect(a.getByTestId("participants").getByRole("listitem")).toHaveCount(2);
  await a.getByTestId("start-room").click();
  await expect(a.getByTestId("waiting-room")).toBeHidden({ timeout: 20_000 });
  for (const p of [a, b]) {
    await p.goto(`/room/${code}?e2e=1`);
    await ready(p);
  }
  // Both live streams are open before anyone draws.
  await a.waitForTimeout(1_000);
  return code;
}

async function ready(p: Page) {
  await expect(p.getByTestId("workspace")).toHaveAttribute("data-status", "ready", {
    timeout: 20_000,
  });
}

const opCount = (p: Page) =>
  p.evaluate(() =>
    (window as unknown as { __dtStudio: { opCount(): number } }).__dtStudio.opCount(),
  );

/** Horizontal band (overlay px) around a page y. */
async function band(p: Page, y: number, half = 50): Promise<[number, number]> {
  const box = (await p.getByTestId("live-overlay").boundingBox())!;
  return [Math.round(y - box.y - half), Math.round(y - box.y + half)];
}

/** Every animation frame: live-overlay ink per band and the canvas's op count. */
async function sample(p: Page, bands: [number, number][]) {
  await p.evaluate((bands) => {
    const w = window as unknown as {
      __frames: Frame[];
      __gen?: number;
      __stop?: boolean;
      __dtStudio: { opCount(): number };
    };
    // A new sampler replaces any earlier one (which stops at its next frame).
    const gen = (w.__gen = (w.__gen ?? 0) + 1);
    w.__stop = false;
    const out: Frame[] = (w.__frames = []);
    const c = document.querySelector<HTMLCanvasElement>('[data-testid="live-overlay"]')!;
    const tick = () => {
      const ink = bands.map(() => 0);
      if (c.width > 0) {
        const px = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
        bands.forEach(([y0, y1], k) => {
          for (let y = Math.max(0, y0); y < Math.min(c.height, y1); y++)
            for (let x = 0; x < c.width; x++) if (px[(y * c.width + x) * 4 + 3]) ink[k]++;
        });
      }
      out.push({ t: performance.now(), ink, ops: w.__dtStudio.opCount() });
      if (!w.__stop && w.__gen === gen) requestAnimationFrame(tick);
    };
    type Frame = { t: number; ink: number[]; ops: number };
    requestAnimationFrame(tick);
  }, bands);
}

async function frames(p: Page): Promise<Frame[]> {
  return p.evaluate(() => {
    const w = window as unknown as { __frames: Frame[]; __stop?: boolean };
    w.__stop = true;
    type Frame = { t: number; ink: number[]; ops: number };
    return w.__frames;
  });
}

/**
 * For the k-th stroke (band k, saved as op opsBefore + k + 1): from the first frame its preview shows
 * until its saved stroke is on the canvas, the preview never vanishes (no blank), and once it
 * has handed over, the preview is gone within `within` ms (no second copy left behind).
 */
function handoff(fr: Frame[], k: number, { opsBefore = 0, within = 1_000 } = {}) {
  const first = fr.findIndex((f) => f.ink[k] > 0);
  expect(first, `stroke ${k + 1} previewed`).toBeGreaterThanOrEqual(0);
  const saved = fr.findIndex((f, i) => i > first && f.ops >= opsBefore + k + 1);
  expect(saved, `stroke ${k + 1} saved`).toBeGreaterThan(first);
  const blank = fr.slice(first, saved).filter((f) => f.ink[k] === 0);
  expect(blank, `stroke ${k + 1}: frames with neither preview nor saved stroke`).toHaveLength(0);
  const gone = fr.findIndex((f, i) => i > saved && f.ink[k] === 0);
  expect(gone, `stroke ${k + 1}: preview left after hand-over`).toBeGreaterThan(saved);
  expect(fr[gone].t - fr[saved].t).toBeLessThan(within);
  // …and stays gone.
  expect(fr.slice(gone).every((f) => f.ink[k] === 0)).toBe(true);
}

async function zigzag(p: Page, x0: number, y0: number, teeth = 6, w = 30, h = 70, steps = 4) {
  await p.mouse.move(x0, y0);
  await p.mouse.down();
  for (let i = 1; i <= teeth; i++) await p.mouse.move(x0 + i * w, y0 + (i % 2 ? -h : 0), { steps });
  await p.mouse.up();
}

/** Pixels (y*w+x) of a screenshot of the overlay's box that differ from `base`. */
async function inkPixels(p: Page, png: Buffer, base: Buffer) {
  return p.evaluate(
    async ([a, b]) => {
      const load = async (s: string) => {
        const bin = Uint8Array.from(atob(s), (ch) => ch.charCodeAt(0));
        const bmp = await createImageBitmap(new Blob([bin], { type: "image/png" }));
        const c = new OffscreenCanvas(bmp.width, bmp.height);
        const x = c.getContext("2d")!;
        x.drawImage(bmp, 0, 0);
        return { w: bmp.width, d: x.getImageData(0, 0, bmp.width, bmp.height).data };
      };
      const [img, bg] = [await load(a), await load(b)];
      const out: number[] = [];
      for (let i = 0; i < img.d.length / 4; i++) {
        const k = i * 4;
        const diff =
          Math.abs(img.d[k] - bg.d[k]) +
          Math.abs(img.d[k + 1] - bg.d[k + 1]) +
          Math.abs(img.d[k + 2] - bg.d[k + 2]);
        if (diff > 60) out.push(i);
      }
      return { w: img.w, px: out };
    },
    [png.toString("base64"), base.toString("base64")] as const,
  );
}

test("a zigzag's preview follows the saved stroke and hands over to it: one copy, no gap", async ({
  browser,
  makeUser,
  signIn,
}) => {
  const ada = await person(browser, await makeUser("Ada"), signIn);
  const bo = await person(browser, await makeUser("Bo"), signIn);
  try {
    await togetherRoom(ada.page, bo.page);
    const art = (await ada.page.getByTestId("artboard").boundingBox())!;
    const y = art.y + art.height * 0.45;
    const box = (await bo.page.getByTestId("live-overlay").boundingBox())!;
    const empty = await bo.page.screenshot({ clip: box });
    await sample(bo.page, [await band(bo.page, y - 35, 70)]);
    // While Ada is still drawing, capture Bo's preview (the overlay alone).
    await ada.page.mouse.move(art.x + art.width * 0.2, y);
    await ada.page.mouse.down();
    for (let i = 1; i <= 6; i++)
      await ada.page.mouse.move(art.x + art.width * 0.2 + i * 30, y + (i % 2 ? -70 : 0), {
        steps: 4,
      });
    await ada.page.mouse.up();
    await expect.poll(() => opCount(bo.page), { timeout: 10_000 }).toBe(1);
    // Keep watching through the hand-over.
    await bo.page.waitForTimeout(1_200);
    handoff(await frames(bo.page), 0);
    const savedShot = await bo.page.screenshot({ clip: box });
    const saved = await inkPixels(bo.page, savedShot, empty);
    expect(saved.px.length).toBeGreaterThan(300);
    // Ada's own canvas shows the same single stroke.
    expect(await opCount(ada.page)).toBe(1);

    // Geometry: replay the same zigzag and read Bo's overlay while it is still a preview.
    await sample(bo.page, [await band(bo.page, y + 160 - 35, 70)]);
    await ada.page.mouse.move(art.x + art.width * 0.2, y + 160);
    await ada.page.mouse.down();
    for (let i = 1; i <= 6; i++)
      await ada.page.mouse.move(art.x + art.width * 0.2 + i * 30, y + 160 + (i % 2 ? -70 : 0), {
        steps: 4,
      });
    // Hold the pen down: the whole stroke is a preview on Bo's side now.
    await expect
      .poll(
        () =>
          bo.page.evaluate(
            () => (window as unknown as { __live: { seq: number }[] }).__live.length,
          ),
        { timeout: 5_000 },
      )
      .toBeGreaterThan(0);
    await bo.page.waitForTimeout(400);
    const preview = await bo.page.getByTestId("live-overlay").evaluate((c: HTMLCanvasElement) => {
      const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
      const out: number[] = [];
      for (let i = 0; i < d.length / 4; i++)
        if (d[i * 4 + 3] > 0 && d[i * 4] < 90 && d[i * 4 + 1] < 90 && d[i * 4 + 2] < 90)
          out.push(i);
      return { w: c.width, px: out };
    });
    await ada.page.mouse.up();
    await expect.poll(() => opCount(bo.page), { timeout: 10_000 }).toBe(2);
    await bo.page.waitForTimeout(1_200);
    handoff(await frames(bo.page), 0, { opsBefore: 1 });
    const both = await inkPixels(bo.page, await bo.page.screenshot({ clip: box }), savedShot);
    const second = new Set(both.px);
    const near = (i: number) => {
      const x = i % both.w;
      const yy = Math.floor(i / both.w);
      for (let dy = -3; dy <= 3; dy++)
        for (let dx = -3; dx <= 3; dx++) if (second.has((yy + dy) * both.w + (x + dx))) return true;
      return false;
    };
    expect(preview.px.length).toBeGreaterThan(200);
    const within3 = preview.px.filter(near).length / preview.px.length;
    // The preview lies on the saved stroke: at least 95% of its pixels within 3 px.
    expect(within3).toBeGreaterThanOrEqual(0.95);
  } finally {
    await ada.close();
    await bo.close();
  }
});

test("quick consecutive strokes each stay visible until their own saved stroke arrives", async ({
  browser,
  makeUser,
  signIn,
}) => {
  const ada = await person(browser, await makeUser("Ada"), signIn);
  const bo = await person(browser, await makeUser("Bo"), signIn);
  try {
    await togetherRoom(ada.page, bo.page);
    // Ada's saves take 350 ms (a far server): her next strokes finish before the first is saved.
    await ada.page.route("**/api/projects/*/updates", async (r) => {
      await new Promise((res) => setTimeout(res, 350));
      await r.continue();
    });
    const art = (await ada.page.getByTestId("artboard").boundingBox())!;
    const ys = [0.3, 0.5, 0.7].map((f) => art.y + art.height * f);
    await sample(bo.page, await Promise.all(ys.map((y) => band(bo.page, y - 20, 45))));
    for (const y of ys) await zigzag(ada.page, art.x + art.width * 0.2, y, 4, 30, 40, 2);
    await expect.poll(() => opCount(bo.page), { timeout: 15_000 }).toBe(3);
    await bo.page.waitForTimeout(1_200);
    const fr = await frames(bo.page);
    for (let k = 0; k < 3; k++) handoff(fr, k);
    expect(await opCount(ada.page)).toBe(3);
  } finally {
    await ada.close();
    await bo.close();
  }
});

test("both drawing at once: each sees the other's strokes once, and a reload shows the same drawing", async ({
  browser,
  makeUser,
  signIn,
}) => {
  const ada = await person(browser, await makeUser("Ada"), signIn);
  const bo = await person(browser, await makeUser("Bo"), signIn);
  try {
    const code = await togetherRoom(ada.page, bo.page);
    const art = (await ada.page.getByTestId("artboard").boundingBox())!;
    const ya = art.y + art.height * 0.3;
    const yb = art.y + art.height * 0.7;
    const bands = [await band(ada.page, ya - 20, 45), await band(ada.page, yb - 20, 45)];
    await sample(ada.page, bands);
    await sample(bo.page, bands);
    for (let r = 0; r < 3; r++) {
      const x = art.x + art.width * (0.1 + r * 0.25);
      await Promise.all([
        zigzag(ada.page, x, ya, 5, 25, 40, 3),
        zigzag(bo.page, x, yb, 5, 25, 40, 3),
      ]);
    }
    for (const p of [ada.page, bo.page])
      await expect.poll(() => opCount(p), { timeout: 15_000 }).toBe(6);
    await ada.page.waitForTimeout(1_200);
    const fa = await frames(ada.page);
    const fb = await frames(bo.page);
    // Each saw the other's previews (Ada: Bo's band 1; Bo: Ada's band 0) and none of their own.
    expect(fb.some((f) => f.ink[0] > 0)).toBe(true);
    expect(fa.some((f) => f.ink[1] > 0)).toBe(true);
    expect(fa.every((f) => f.ink[0] === 0)).toBe(true);
    expect(fb.every((f) => f.ink[1] === 0)).toBe(true);
    // Each slice arrived at most once on each path; nothing is left on either overlay. (With
    // the realtime service on, a slice may come over the socket and the room stream both, while
    // the service isn't sure who is where: the app shows it once, as the pixels above show.)
    for (const p of [ada.page, bo.page]) {
      const evs = await p.evaluate(() => (window as unknown as { __live: LiveEv[] }).__live);
      type LiveEv = { t: number; strokeId: string; seq: number; via: string };
      for (const via of ["stream", "socket"]) {
        const keys = evs.filter((e) => e.via === via).map((e) => `${e.strokeId}:${e.seq}`);
        expect(new Set(keys).size, `${via}: no slice twice`).toBe(keys.length);
      }
      expect(new Set(evs.map((e) => e.strokeId)).size).toBe(3);
      expect(
        fa
          .at(-1)!
          .ink.concat(fb.at(-1)!.ink)
          .every((n) => n === 0),
      ).toBe(true);
    }
    // What both see is what was saved: a fresh load renders exactly the same pixels.
    const sum = (p: Page) =>
      p.evaluate(() =>
        (
          window as unknown as { __dtStudio: { frameSum(): Promise<number | null> } }
        ).__dtStudio.frameSum(),
      );
    const [sumA, sumB] = [await sum(ada.page), await sum(bo.page)];
    expect(sumA).not.toBeNull();
    expect(sumB).toBe(sumA);
    await bo.page.goto(`/room/${code}?e2e=1`);
    await ready(bo.page);
    await expect.poll(() => opCount(bo.page), { timeout: 10_000 }).toBe(6);
    await expect.poll(() => sum(bo.page), { timeout: 10_000 }).toBe(sumA);
  } finally {
    await ada.close();
    await bo.close();
  }
});

test("a discarded stroke's preview goes at once, not after the 6 s timeout", async ({
  browser,
  makeUser,
  signIn,
}) => {
  const ada = await person(browser, await makeUser("Ada"), signIn);
  const bo = await person(browser, await makeUser("Bo"), signIn);
  try {
    await togetherRoom(ada.page, bo.page);
    const art = (await ada.page.getByTestId("artboard").boundingBox())!;
    const y = art.y + art.height * 0.5;
    await sample(bo.page, [await band(bo.page, y)]);
    await ada.page.mouse.move(art.x + art.width * 0.2, y);
    await ada.page.mouse.down();
    for (let i = 1; i <= 15; i++) await ada.page.mouse.move(art.x + art.width * 0.2 + i * 10, y);
    await expect
      .poll(
        () =>
          bo.page.evaluate(() =>
            (window as unknown as { __frames: Frame[] }).__frames.some((f) => f.ink[0] > 0),
          ),
        { timeout: 5_000 },
      )
      .toBe(true);
    const t0 = await bo.page.evaluate(() => performance.now());
    await ada.page.keyboard.press("Escape");
    await ada.page.mouse.up();
    await expect
      .poll(
        () =>
          bo.page.evaluate(
            () => (window as unknown as { __frames: Frame[] }).__frames.at(-1)!.ink[0],
          ),
        { timeout: 3_000 },
      )
      .toBe(0);
    const t1 = await bo.page.evaluate(() => performance.now());
    expect(t1 - t0).toBeLessThan(2_000);
    expect(await opCount(ada.page)).toBe(0);
    expect(await opCount(bo.page)).toBe(0);
  } finally {
    await ada.close();
    await bo.close();
  }
});

test("with the realtime service on, strokes in progress go over its socket, not POST /live", async ({
  browser,
  makeUser,
  signIn,
}) => {
  const { realtime } = JSON.parse(readFileSync(STATE_FILE, "utf8")) as { realtime?: boolean };
  test.skip(!realtime, "needs E2E_REALTIME=1 (and a build with REALTIME_URL)");
  const ada = await person(browser, await makeUser("Ada"), signIn);
  const bo = await person(browser, await makeUser("Bo"), signIn);
  try {
    const posts: string[] = [];
    ada.page.on("request", (r) => {
      if (r.method() === "POST" && /\/api\/rooms\/[^/]+\/live$/.test(r.url())) posts.push(r.url());
    });
    const sent: { t: string }[] = [];
    ada.page.on("websocket", (ws) =>
      ws.on("framesent", (f) => {
        try {
          sent.push(JSON.parse(String(f.payload)));
        } catch {
          /* not ours */
        }
      }),
    );
    await togetherRoom(ada.page, bo.page);
    const art = (await ada.page.getByTestId("artboard").boundingBox())!;
    const ys = [0.3, 0.5].map((f) => art.y + art.height * f);
    await sample(bo.page, await Promise.all(ys.map((y) => band(bo.page, y - 20, 45))));
    for (const y of ys) await zigzag(ada.page, art.x + art.width * 0.2, y, 6, 30, 40, 4);
    await expect.poll(() => opCount(bo.page), { timeout: 15_000 }).toBe(2);
    await bo.page.waitForTimeout(1_200);
    const fr = await frames(bo.page);
    for (let k = 0; k < 2; k++) handoff(fr, k);
    expect(sent.some((m) => m.t === "grant")).toBe(true);
    expect(sent.filter((m) => m.t === "live").length).toBeGreaterThanOrEqual(4);
    expect(posts, "no slice fell back to POST /live").toHaveLength(0);
    const heard = await bo.page.evaluate(
      () => (window as unknown as { __live: { via: string }[] }).__live,
    );
    expect(heard.length).toBeGreaterThanOrEqual(4);
    // Bo's own socket brought them: the service sent them straight there.
    expect(heard.filter((h) => h.via === "socket").length).toBeGreaterThanOrEqual(4);
  } finally {
    await ada.close();
    await bo.close();
  }
});
