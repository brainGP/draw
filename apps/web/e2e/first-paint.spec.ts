import { expect, test } from "./fixtures";

// The renderer is the same everywhere; one engine is enough.
test.skip(({ browserName }) => browserName !== "chromium", "chromium only");

test("a busy canvas opens under a preview with progress, then shows the drawing", async ({
  page,
  makeUser,
  signIn,
  seedProject,
}) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  const ada = await makeUser("Ada");
  const id = await seedProject(ada, { name: "Busy", canvasWidth: 4000, canvasHeight: 3000 });
  await signIn(page, ada);
  await page.goto(`/canvas/${id}?e2e=1`);
  const ws = page.getByTestId("workspace");
  await expect(ws).toHaveAttribute("data-status", "ready", { timeout: 45_000 });
  // An empty canvas never shows the cover.
  await expect(page.getByTestId("paint-cover")).toHaveCount(0);

  await page.keyboard.press("b");
  const box = (await page.locator("canvas").first().boundingBox())!;
  for (let i = 0; i < 30; i++) {
    const y = box.y + 20 + ((box.height - 40) * i) / 30;
    await page.mouse.move(box.x + 10, y);
    await page.mouse.down();
    for (let k = 1; k <= 12; k++)
      await page.mouse.move(box.x + 10 + ((box.width - 20) * k) / 12, y + (k % 2 ? 14 : -14));
    await page.mouse.up();
  }
  await page.waitForTimeout(2500);

  // Slow frames down (like a slow phone), so the tiles take a while to build.
  await page.addInitScript(() => {
    const raf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (cb) => setTimeout(() => raf(cb), 400) as unknown as number;
  });
  await page.reload();
  const cover = page.getByTestId("paint-cover");
  await expect(cover).toBeVisible({ timeout: 45_000 });
  await expect(cover).toContainText(/Painting the drawing… \d+%/);
  // Gone when everything in view is drawn; nothing in its way after.
  await expect(cover).toHaveCount(0, { timeout: 30_000 });
  await expect(ws).toHaveAttribute("data-status", "ready");
});
