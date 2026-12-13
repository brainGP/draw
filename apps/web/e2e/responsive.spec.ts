import path from "node:path";
import { expect, test } from "./fixtures";

/** Optional: also write screenshots to a folder for manual design review. */
const SHOT_DIR = process.env.E2E_SCREENSHOT_DIR;
const shot = (name: string) => (SHOT_DIR ? { path: path.join(SHOT_DIR, `${name}.png`) } : {});

const VIEWPORTS = [
  { name: "mobile", width: 375, height: 812 },
  { name: "tablet", width: 820, height: 1180 },
  { name: "laptop", width: 1280, height: 800 },
  { name: "desktop", width: 1440, height: 900 },
] as const;

for (const vp of VIEWPORTS) {
  test.describe(`responsive: ${vp.name} ${vp.width}×${vp.height}`, () => {
    test.use({ viewport: { width: vp.width, height: vp.height } });

    test("canvases page layout, navigation and dialogs fit the screen", async ({
      page,
      makeUser,
      signIn,
      seedProject,
    }, testInfo) => {
      const ada = await makeUser("Ada");
      for (let i = 0; i < 6; i++) {
        await seedProject(ada, {
          name: `A rather long canvas name number ${i + 1} for layout`,
          canvasWidth: i % 2 ? 1080 : 1920,
          canvasHeight: i % 2 ? 1920 : 1080,
          backgroundTransparent: i === 2,
        });
      }
      await signIn(page, ada);
      await page.goto("/canvas");
      await expect(page.getByTestId("project-card").first()).toBeVisible();

      const noHorizontalOverflow = () =>
        page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
      expect(await noHorizontalOverflow()).toBe(true);

      const desktop = vp.width >= 1024;
      const sidebar = page.getByRole("complementary");
      const menuButton = page.getByRole("button", { name: "Open navigation" });
      if (desktop) {
        await expect(sidebar).toBeVisible();
        await expect(menuButton).toBeHidden();
      } else {
        await expect(sidebar).toBeHidden();
        await expect(menuButton).toBeVisible();
        await menuButton.click();
        const nav = page.getByRole("dialog", { name: "Navigation" });
        await expect(nav.getByRole("link", { name: "Shared with me" })).toBeVisible();
        await nav.getByRole("link", { name: "Recently deleted" }).click();
        await expect(page.getByRole("heading", { name: "Recently deleted" })).toBeVisible();
        await page.goto("/canvas");
        await expect(page.getByTestId("project-card").first()).toBeVisible();
      }

      // Mobile gets a floating create button; larger screens get the header button.
      const fab = page.getByRole("button", { name: "New canvas", exact: true }).last();
      if (vp.width < 640) await expect(fab).toBeVisible();

      // Cards never overflow their column and show at least 2 per row. Measured once the
      // cards' pop-in animation has settled (it moves them for a moment).
      await page.evaluate(() =>
        Promise.all(
          document
            .getAnimations()
            .filter((a) => a.effect?.getTiming().iterations !== Infinity)
            .map((a) => a.finished.catch(() => {})),
        ),
      );
      const boxes = await page
        .getByTestId("project-card")
        .evaluateAll((els) => els.slice(0, 3).map((e) => e.getBoundingClientRect().toJSON()));
      expect(boxes[0].top).toBeCloseTo(boxes[1].top, 0);
      for (const b of boxes) expect(b.right).toBeLessThanOrEqual(vp.width);

      // Touch targets on small screens are at least ~32px.
      if (vp.width < 1024) {
        const h = await menuButton.evaluate((el) => el.getBoundingClientRect().height);
        expect(h).toBeGreaterThanOrEqual(40);
      }

      await testInfo.attach(`canvases-${vp.name}`, {
        body: await page.screenshot({ fullPage: true, ...shot(`canvases-${vp.name}`) }),
        contentType: "image/png",
      });

      // The New canvas dialog fits within the viewport (bottom sheet on mobile).
      await page.goto("/canvas?new=1");
      const dialog = page.getByRole("dialog", { name: "New canvas" });
      await expect(dialog).toBeVisible();
      const d = await dialog.evaluate((el) => el.getBoundingClientRect().toJSON());
      expect(d.left).toBeGreaterThanOrEqual(0);
      expect(d.right).toBeLessThanOrEqual(vp.width + 0.5);
      expect(d.height).toBeLessThanOrEqual(vp.height);
      await expect(dialog.getByRole("button", { name: "Create canvas" })).toBeInViewport();
      expect(await noHorizontalOverflow()).toBe(true);
      await testInfo.attach(`new-canvas-${vp.name}`, {
        body: await page.screenshot(shot(`new-canvas-${vp.name}`)),
        contentType: "image/png",
      });

      // The workspace artboard fits on screen.
      await page.keyboard.press("Escape");
      await page.getByTestId("project-card").first().getByRole("link").first().click();
      const art = page.getByTestId("artboard");
      await expect(art).toBeVisible();
      const a = await art.evaluate((el) => el.getBoundingClientRect().toJSON());
      expect(a.right).toBeLessThanOrEqual(vp.width);
      expect(a.bottom).toBeLessThanOrEqual(vp.height);
      expect(a.width).toBeGreaterThan(100);
      await testInfo.attach(`workspace-${vp.name}`, {
        body: await page.screenshot(shot(`workspace-${vp.name}`)),
        contentType: "image/png",
      });
    });
  });
}
