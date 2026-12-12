import { expect, test } from "./fixtures";

/** Panned far away from the canvas: a pill points back to it, and tapping it fits it again. */
test.skip(({ browserName }) => browserName !== "chromium", "covered in Chromium");
test.use({ viewport: { width: 1280, height: 800 } });

test("a guide points back to your canvas when you wander off", async ({
  page,
  makeUser,
  signIn,
  seedProject,
}) => {
  const ada = await makeUser("Ada");
  const id = await seedProject(ada, { name: "Far", canvasWidth: 800, canvasHeight: 600 });
  await signIn(page, ada);
  await page.goto(`/canvas/${id}?e2e=1`);
  await expect(page.getByTestId("workspace")).toHaveAttribute("data-status", "ready", {
    timeout: 45_000,
  });
  const home = page.getByTestId("canvas-home");
  await expect(home).toHaveCount(0);

  // Pan a long way right (two-finger scroll): the canvas is off to the left.
  await page.mouse.move(640, 400);
  for (let i = 0; i < 8; i++) await page.mouse.wheel(400, 0);
  await expect(home).toBeVisible();
  await expect(home).toHaveText("Back to your canvas");
  const box = (await home.boundingBox())!;
  expect(box.x).toBeLessThan(400); // on the side the canvas is on

  await home.click();
  await expect(home).toHaveCount(0);
});
