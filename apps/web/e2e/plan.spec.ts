import { expect, test } from "./fixtures";

/** The comparison must fit the card, not merely avoid overflow of the page itself. */
test("Plan comparison exposes both plans without horizontal scrolling", async ({
  page,
  makeUser,
  signIn,
}) => {
  const user = await makeUser("Plan Reader");
  await signIn(page, user);
  for (const width of [320, 375, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/settings/plan");
    await expect(page.getByTestId("plan-name")).toBeVisible();
    await expect(page.getByLabel("Loading your plan")).toHaveCount(0);
    const table = page.getByTestId("plan-compare");
    await expect(table).toBeVisible();
    const geometry = await table.evaluate((el) => {
      const pro = el.querySelector("thead th:last-child")!.getBoundingClientRect();
      const box = el.parentElement!;
      return {
        scroll: box.scrollWidth,
        client: box.clientWidth,
        right: pro.right,
        left: pro.left,
        viewport: innerWidth,
      };
    });
    expect(geometry.scroll, `card overflow at ${width}px`).toBeLessThanOrEqual(geometry.client);
    expect(geometry.left).toBeGreaterThanOrEqual(0);
    expect(geometry.right).toBeLessThanOrEqual(geometry.viewport);
    await expect(table.getByRole("columnheader", { name: "Pro", exact: true })).toBeVisible();
  }
});

test("public policies display 30 days and the cancellation/deletion safeguards", async ({
  page,
}) => {
  await page.goto("/refund");
  await expect(page.getByRole("heading", { level: 1, name: "Refund policy" })).toBeVisible();
  await expect(page.locator("main")).toContainText("30 days");
  await expect(page.locator("main")).not.toContainText("within 7 days");
  await expect(page.locator("main")).toContainText("retry cancellation");
  await page.goto("/terms");
  await expect(page.getByRole("heading", { level: 1, name: "Terms of service" })).toBeVisible();
  await expect(page.locator("main")).toContainText("Deleting your account cancels Pro immediately");
  await expect(page.locator("main")).toContainText("30 days");
  await expect(page.locator("main")).not.toContainText("doesn't stop Paddle from renewing");
});
