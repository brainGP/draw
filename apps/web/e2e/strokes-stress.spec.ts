import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

/**
 * Strokes must never vanish. Real mouse input through the production workspace, with the
 * `?e2e=1` test handle (counts and live-vs-rebuild comparison). Each test isolates one way a
 * finished stroke could be lost: a cancelled stroke, a stroke stored with the wrong brush,
 * tiles rebuilt differently from what was drawn, or a reload missing the newest strokes.
 */

type Handle = {
  counts(): { committed: number; cancelled: number };
  opCount(): number;
  frameSum(): Promise<number | null>;
  liveVsRebuild(): Promise<{ bad: number; maxDelta: number } | null>;
  thumbnailNow(): boolean;
};

/** Runs `fn` in the page with the studio's test handle. */
const h = <T>(page: Page, fn: (s: Handle) => T | Promise<T>) =>
  page.evaluate((src) => {
    const handle = (window as unknown as { __dtStudio: unknown }).__dtStudio;
    return new Function("s", `return (${src})(s);`)(handle);
  }, fn.toString()) as Promise<T>;

async function open(page: Page, url: string) {
  await page.goto(url);
  await expect(page.getByTestId("workspace")).toHaveAttribute("data-status", "ready", {
    timeout: 45_000,
  });
  await page.waitForFunction(() => "__dtStudio" in window);
}

async function box(page: Page) {
  return (await page.getByTestId("artboard").boundingBox())!;
}

/** One stroke; `during` runs while the button is held (keys, thumbnails). */
async function stroke(
  page: Page,
  from: [number, number],
  to: [number, number],
  steps = 8,
  during?: () => Promise<void>,
) {
  await page.mouse.move(from[0], from[1]);
  await page.mouse.down();
  for (let i = 1; i <= steps; i++) {
    await page.mouse.move(
      from[0] + ((to[0] - from[0]) * i) / steps,
      from[1] + ((to[1] - from[1]) * i) / steps,
    );
    if (i === steps >> 1 && during) await during();
  }
  await page.mouse.up();
}

const counts = (page: Page) =>
  h(page, (s) => ({ ...s.counts(), ops: s.opCount() })) as Promise<{
    committed: number;
    cancelled: number;
    ops: number;
  }>;

test.describe("strokes never vanish", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  let url = "";
  test.beforeEach(async ({ page, makeUser, signIn, seedProject }) => {
    const ada = await makeUser("Ada");
    const id = await seedProject(ada, { name: "Stress", canvasWidth: 1600, canvasHeight: 1000 });
    await signIn(page, ada);
    url = `/canvas/${id}?e2e=1`;
  });

  test("back-to-back strokes with no pause are all committed", async ({ page }) => {
    await open(page, url);
    const b = await box(page);
    const n = 60;
    for (let i = 0; i < n; i++) {
      const y = b.y + b.height * 0.2 + (i % 30) * (b.height * 0.02);
      const x = b.x + b.width * (i < 30 ? 0.3 : 0.55);
      // No waits between pointerup and the next pointerdown.
      await stroke(page, [x, y], [x + b.width * 0.12, y + 3], 4);
    }
    await expect.poll(() => counts(page)).toEqual({ committed: n, cancelled: 0, ops: n });
    expect((await h(page, (s) => s.liveVsRebuild()))!.bad).toBe(0);
  });

  test("changing size or opacity mid-stroke keeps the stroke as drawn", async ({ page }) => {
    await open(page, url);
    const b = await box(page);
    for (let i = 0; i < 12; i++) {
      const y = b.y + b.height * (0.2 + i * 0.05);
      await stroke(page, [b.x + b.width * 0.2, y], [b.x + b.width * 0.8, y], 12, async () => {
        await page.keyboard.press(i % 2 ? "BracketLeft" : "BracketRight");
        await page.keyboard.press(i % 2 ? "BracketLeft" : "BracketRight");
      });
    }
    await expect.poll(async () => (await counts(page)).committed).toBe(12);
    expect((await h(page, (s) => s.liveVsRebuild()))!.bad).toBe(0);
  });

  test("a thumbnail rendered mid-stroke doesn't change or drop the stroke", async ({ page }) => {
    await open(page, url);
    const b = await box(page);
    for (let i = 0; i < 8; i++) {
      const y = b.y + b.height * (0.25 + i * 0.07);
      await stroke(page, [b.x + b.width * 0.25, y], [b.x + b.width * 0.75, y], 10, async () => {
        await h(page, (s) => s.thumbnailNow());
      });
    }
    await expect.poll(async () => (await counts(page)).committed).toBe(8);
    expect((await h(page, (s) => s.liveVsRebuild()))!.bad).toBe(0);
  });

  test("tile eviction and zooming between strokes keep every stroke", async ({ page }) => {
    await open(page, `${url}&budget=24`);
    const b = await box(page);
    for (let i = 0; i < 30; i++) {
      const y = b.y + b.height * (0.1 + (i % 15) * 0.055);
      const x = b.x + b.width * (i < 15 ? 0.1 : 0.5);
      await stroke(page, [x, y], [x + b.width * 0.35, y + 6], 6);
      if (i % 5 === 4) {
        await page.keyboard.press("ControlOrMeta+=");
        await page.keyboard.press("ControlOrMeta+0");
      }
    }
    await expect.poll(async () => (await counts(page)).committed).toBe(30);
    expect((await h(page, (s) => s.liveVsRebuild()))!.bad).toBe(0);
  });

  test("a reload right after drawing shows every stroke", async ({ page }) => {
    await open(page, url);
    const b = await box(page);
    for (let i = 0; i < 20; i++) {
      const y = b.y + b.height * (0.15 + i * 0.035);
      await stroke(page, [b.x + b.width * 0.2, y], [b.x + b.width * 0.8, y], 6);
    }
    await expect.poll(async () => (await counts(page)).ops).toBe(20);
    const before = await h(page, (s) => s.frameSum());
    // Reload immediately: no waiting for the save indicator.
    await page.reload();
    await open(page, url);
    expect(await h(page, (s) => s.opCount())).toBe(20);
    expect(await h(page, (s) => s.frameSum())).toBe(before);
  });
});
