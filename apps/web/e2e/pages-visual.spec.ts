import path from "node:path";
import { expect, test } from "./fixtures";

/**
 * Every public and dashboard page at the widths the redesign must support: nothing may
 * overflow horizontally, the main heading must be visible, and tap targets stay usable.
 * Set E2E_SCREENSHOT_DIR to also write full-page screenshots for design review.
 */
const SHOT_DIR = process.env.E2E_SCREENSHOT_DIR;
const VIEWPORTS: { width: number; height: number }[] = [
  ...[320, 360, 375, 390, 430].map((width) => ({ width, height: 800 })),
  { width: 844, height: 390 }, // phone in landscape
  ...[768, 1024, 1280, 1440, 1920].map((width) => ({ width, height: 900 })),
];

type Box = { x: number; y: number; width: number; height: number };

for (const { width, height } of VIEWPORTS) {
  test.describe(`pages at ${width}×${height}`, () => {
    test.use({ viewport: { width, height } });

    test("landing, login, canvases, settings fit and render", async ({
      page,
      makeUser,
      signIn,
      seedProject,
    }) => {
      const noOverflow = async (label: string) => {
        const { scroll, inner } = await page.evaluate(() => ({
          scroll: document.documentElement.scrollWidth,
          inner: window.innerWidth,
        }));
        expect(scroll, `${label}: horizontal overflow`).toBeLessThanOrEqual(inner);
        if (SHOT_DIR) {
          await page.waitForTimeout(1_800); // let the decorative stroke animation finish
          await page.screenshot({
            path: path.join(SHOT_DIR, `${label}-${width}.png`),
            fullPage: true,
          });
        }
      };

      await page.goto("/");
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await noOverflow("landing");

      await page.goto("/login");
      await expect(page.getByRole("button", { name: "Continue with Google" })).toBeVisible();
      await noOverflow("login");

      const ada = await makeUser("Ada Lovelace");
      for (let i = 0; i < 5; i++) {
        await seedProject(ada, {
          name:
            i === 0
              ? "A very long canvas name that should truncate nicely in cards"
              : `Sketch ${i}`,
          canvasWidth: i % 2 ? 1080 : 1920,
          canvasHeight: i % 2 ? 1920 : 1080,
          backgroundColor: ["#ffffff", "#f4efe6", "#101014", "#ffe359", "#59acff"][i],
          backgroundTransparent: i === 3,
        });
      }
      await signIn(page, ada);
      await page.goto("/canvas");
      await expect(page.getByRole("heading", { name: "Welcome back, Ada" })).toBeVisible();
      await expect(page.getByTestId("project-card").first()).toBeVisible();
      await noOverflow("canvases");

      await page.goto("/settings");
      await expect(page.getByRole("heading", { name: "Profile" })).toBeVisible();
      await noOverflow("settings");

      // The workspace: the canvas fills the screen, tools are reachable, nothing overflows.
      const id = await seedProject(ada, {
        name: "Layout check",
        canvasWidth: 1920,
        canvasHeight: 1080,
      });
      await page.goto(`/canvas/${id}`);
      await expect(page.getByTestId("workspace")).toHaveAttribute("data-status", "ready", {
        timeout: 45_000,
      });
      const tools = page.getByRole("navigation", { name: "Tools" }).filter({ visible: true });
      await expect(tools).toHaveCount(1);
      await expect(tools).toBeInViewport({ ratio: 1 });
      await expect(page.getByRole("link", { name: "Back to your canvases" })).toBeInViewport();
      await expect(page.getByRole("button", { name: /^Undo/ })).toBeInViewport();
      const label = `${width}×${height}`;
      const apart = (a: Box, c: Box) =>
        a.x + a.width <= c.x ||
        c.x + c.width <= a.x ||
        a.y + a.height <= c.y ||
        c.y + c.height <= a.y;
      const ub = (await page.getByRole("button", { name: /^Undo/ }).boundingBox())!;
      // The title pill and the undo/redo pill don't overlap either.
      const title = (await page
        .getByRole("link", { name: "Back to your canvases" })
        .locator("xpath=..")
        .boundingBox())!;
      expect(apart(title, ub), `${label}: title overlaps undo`).toBe(true);
      // Phone brush strip: the size value and the settings button don't overlap.
      const strip = page.getByTestId("brush-strip").filter({ visible: true });
      if (await strip.count()) {
        const value = (await strip.getByText(/^\d+ px$/).boundingBox())!;
        const gear = (await strip.getByRole("button", { name: "Brush settings" }).boundingBox())!;
        expect(apart(value, gear), `${label}: size value under the settings button`).toBe(true);
      }
      if (width >= 1024)
        await expect(page.getByRole("region", { name: "Layers" })).toBeInViewport();
      await noOverflow("workspace");
    });
  });
}
