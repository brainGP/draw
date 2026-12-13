import { expect, test } from "./fixtures";

/** Phones: the create sheets open at once and close with a drag down from the top. */
test.use({ viewport: { width: 390, height: 780 }, hasTouch: true });

test("the New canvas sheet opens right away and closes when dragged down", async ({
  page,
  makeUser,
  signIn,
}) => {
  await signIn(page, await makeUser("Ada Lovelace"));
  await page.goto("/canvas");
  const plus = page.locator("button.fixed[aria-label='New canvas']");
  await expect(plus).toBeVisible();

  const t0 = Date.now();
  await plus.click();
  const dialog = page.getByRole("dialog", { name: "New canvas" });
  await expect(dialog).toBeVisible();
  // No trip to the server: the sheet is there well under a second.
  expect(Date.now() - t0).toBeLessThan(1_000);
  await expect(page).toHaveURL(/\?new=1$/);

  const settled = () =>
    dialog.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  await settled();
  // A short drag springs back.
  const box = (await dialog.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + 12;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + 30, { steps: 6 });
  await page.waitForTimeout(400);
  await page.mouse.up();
  await page.waitForTimeout(400);
  await expect(dialog).toBeVisible();
  expect((await dialog.boundingBox())!.y).toBeCloseTo(box.y, 0);

  // A long drag closes it.
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + 260, { steps: 10 });
  await page.mouse.up();
  await expect(dialog).toBeHidden();
  await expect(page).not.toHaveURL(/new=1/);

  // And it opens again, in place.
  await plus.click();
  await expect(dialog).toBeVisible();
  await settled();
  expect((await dialog.boundingBox())!.y).toBeCloseTo(box.y, 0);
});
