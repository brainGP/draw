import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

/**
 * Strokes must never vanish. Real mouse input through the production workspace, with the
 * `?e2e=1` test handle (counts and live-vs-rebuild comparison). Each test isolates one way a
 * finished stroke could be lost: a cancelled stroke, a stroke stored with the wrong brush,
 * tiles rebuilt differently from what was drawn, or a reload missing the newest strokes.
 */

type Handle = {
  counts(): {
    committed: number;
    cancelled: number;
    reasons: Record<string, number>;
    recovered: Record<string, number>;
  };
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
    reasons: Record<string, number>;
    recovered: Record<string, number>;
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
    await expect
      .poll(async () => {
        const { committed, cancelled, ops } = await counts(page);
        return { committed, cancelled, ops };
      })
      .toEqual({ committed: n, cancelled: 0, ops: n });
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

  test("everyday interruptions never discard a stroke (and every discard names its reason)", async ({
    page,
  }) => {
    const warnings: string[] = [];
    page.on("console", (m) => {
      if (m.type() === "warning" && m.text().includes("stroke was discarded"))
        warnings.push(m.text());
    });
    await open(page, url);
    let b = await box(page);
    let cx = b.x + b.width * 0.2;
    let y = 0;
    let row = 0;
    // Rows down the artboard, then a second column: every press lands on the artwork.
    const next = () => {
      const k = row++;
      cx = b.x + b.width * (k < 12 ? 0.2 : 0.55);
      return (y = b.y + b.height * (0.08 + (k % 12) * 0.07));
    };
    const steps: string[] = [];
    const check = async (label: string) => {
      steps.push(label);
      const c = await counts(page);
      expect(c.cancelled, `${label}: ${JSON.stringify(c.reasons)}`).toBe(0);
      expect(c.committed, label).toBe(steps.length);
    };

    // A quick click is a dot, not a discard.
    await page.mouse.click(cx, next());
    await check("click");
    // Released over the side panel, and outside the window.
    // (The artboard test id spans the whole canvas area; the panel sits over its right side.)
    const panel = (await page.getByRole("heading", { name: "Layers" }).boundingBox())!;
    await stroke(page, [cx, next()], [panel.x + 20, y], 10);
    await check("release over panel");
    await stroke(page, [cx, next()], [1400, y], 10);
    // Back over the canvas with the button up. Firefox under Playwright delivers no pointerup
    // outside the viewport: the buttonless move ends the stroke instead.
    await page.mouse.move(cx, y + 10);
    await check("release outside the window");
    // Across the bottom tool-options bar and back onto the canvas.
    const opts = (await page.getByTestId("tool-options").boundingBox())!;
    await stroke(page, [opts.x + 40, opts.y - 60], [opts.x + 80, opts.y + opts.height / 2], 10);
    await check("drag over options bar");
    // Right after closing each menu or popover.
    await page.getByTestId("brush-menu").filter({ visible: true }).click();
    await page.keyboard.press("Escape");
    await stroke(page, [cx, next()], [cx + 200, y]);
    await check("after brush menu");
    await page.getByTestId("zoom-level").click();
    await page.getByRole("menuitem", { name: "Fit to screen" }).click();
    await page.waitForTimeout(100);
    b = await box(page); // the artboard moved
    await stroke(page, [cx, next()], [cx + 200, y]);
    await check("after zoom menu");
    await page.getByRole("button", { name: "More for Layer 1" }).click();
    await page.keyboard.press("Escape");
    await stroke(page, [cx, next()], [cx + 200, y]);
    await check("after layer menu");
    // Drawing while the colour popover is open: the drag doesn't dismiss it (Radix treats a
    // drag as no outside click), and the stroke commits. Escape then closes it.
    await page
      .getByRole("button", { name: /^Current colour/ })
      .first()
      .click();
    const popover = page.locator("[data-radix-popper-content-wrapper]");
    await expect(popover).toHaveCount(1);
    // Away from the popover, which covers the artboard's left part at this size.
    const px = b.x + b.width * 0.6;
    await stroke(page, [px, next()], [px + 150, y]);
    await check("drawing with the colour popover open");
    await page.keyboard.press("Escape");
    await expect(popover).toHaveCount(0);
    // Keys that don't end a stroke: size, opacity of swap, space, and the current tool's key.
    for (const key of ["[", "]", "x", "b"]) {
      await stroke(page, [cx, next()], [cx + 200, y], 8, () => page.keyboard.press(key));
      await check(`key ${key} mid-stroke`);
    }
    // Window blur mid-stroke.
    await stroke(page, [cx, next()], [cx + 200, y], 8, async () => {
      await page.evaluate(() => window.dispatchEvent(new Event("blur")));
    });
    await check("window blur");

    // Switching tools mid-stroke keeps the stroke as drawn, then switches.
    await stroke(page, [cx, next()], [cx + 200, y], 8, () => page.keyboard.press("e"));
    await check("tool switch mid-stroke keeps the stroke");
    await expect(page.getByTestId("workspace")).toHaveAttribute("data-tool", "eraser");
    await page.keyboard.press("b");

    // Escape is the user's own cancel: a named discard, and no warning.
    await stroke(page, [cx, next()], [cx + 200, y], 8, () => page.keyboard.press("Escape"));
    const c = await counts(page);
    expect(c.reasons).toEqual({ escape: 1 });
    expect(warnings).toEqual([]);
  });

  test("a stroke survives the browser dropping pointer capture mid-stroke", async ({ page }) => {
    await open(page, url);
    const b = await box(page);
    const y = b.y + b.height * 0.4;
    // Seen in Brave on a real machine: capture lost while the button is still down. The
    // stroke the user sees must be kept, including the part drawn after the loss.
    await stroke(page, [b.x + b.width * 0.2, y], [b.x + b.width * 0.6, y], 10, async () => {
      await page.evaluate(() => {
        const c = document.querySelector("canvas")!;
        for (const id of [1, 0, 2]) if (c.hasPointerCapture(id)) c.releasePointerCapture(id);
      });
    });
    const c = await counts(page);
    expect(c.cancelled, JSON.stringify(c.reasons)).toBe(0);
    expect(c.committed).toBe(1);
    expect(c.ops).toBe(1);
    expect((await h(page, (s) => s.liveVsRebuild()))!.bad).toBe(0);
  });
});
