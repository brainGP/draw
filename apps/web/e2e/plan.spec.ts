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
    for (const [label, free, pro] of [
      ["Canvases", 20, 300],
      ["Open rooms", 2, 15],
      ["Sharing", 10, 50],
      ["Layers", 32, 64],
    ] as const) {
      const row = table
        .getByRole("row")
        .filter({ has: page.getByRole("rowheader", { name: new RegExp(`^${label}`) }) });
      await expect(row.getByRole("cell")).toHaveText([String(free), String(pro)]);
    }
    await expect(page.getByTestId("plan-cards")).toBeVisible();
    await expect(page.getByText("Coming soon", { exact: true })).toBeVisible();
    if (process.env.SHOTS)
      await page.screenshot({
        path: `${process.env.SHOTS}/plan-free-${width}.png`,
        fullPage: true,
      });
  }
});

test("Pro shows the effective quota and retains management details", async ({
  page,
  makeUser,
  signIn,
  db,
}) => {
  const user = await makeUser("Pro Reader");
  await db
    .collection("users")
    .updateOne(
      { _id: user.id },
      { $set: { billing: { plan: "pro_monthly", proUntil: new Date(Date.now() + 86_400_000) } } },
    );
  await signIn(page, user);
  await page.setViewportSize({ width: 375, height: 900 });
  await page.goto("/settings/plan");
  await expect(page.getByTestId("plan-name")).toHaveText("Pro");
  await expect(page.getByTestId("plan-usage-projects")).toHaveText("0 / 300");
  await expect(page.getByTestId("plan-usage-rooms")).toHaveText("0 / 15");
});

test("Free exports a standard opaque image; Pro preserves native 4K and transparency", async ({
  page,
  makeUser,
  signIn,
  seedProject,
  db,
}) => {
  const user = await makeUser("Export Plans");
  const id = await seedProject(user, {
    canvasWidth: 4000,
    canvasHeight: 2000,
    backgroundTransparent: true,
  });
  await signIn(page, user);
  for (const pro of [false, true]) {
    if (pro)
      await db.collection("users").updateOne(
        { _id: user.id },
        {
          $set: { billing: { plan: "pro_monthly", proUntil: new Date(Date.now() + 86_400_000) } },
        },
      );
    await page.goto(`/canvas/${id}`);
    await expect(page.getByTestId("workspace")).toHaveAttribute("data-status", "ready", {
      timeout: 45_000,
    });
    await page.getByRole("button", { name: "Export image" }).click();
    const dialog = page.getByTestId("export-dialog");
    const transparency = dialog.getByRole("checkbox", { name: /Keep transparent/ });
    if (pro) {
      await expect(transparency).toBeEnabled();
      await expect(transparency).toBeChecked();
    } else await expect(transparency).toBeDisabled();
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      dialog.getByTestId("export-download").click(),
    ]);
    const { readFileSync } = await import("node:fs");
    const bytes = readFileSync((await download.path())!);
    expect(bytes.readUInt32BE(16)).toBe(pro ? 4000 : 2048);
    expect(bytes.readUInt32BE(20)).toBe(pro ? 2000 : 1024);
    const alpha = await page.evaluate(async (base64) => {
      const bitmap = await createImageBitmap(
        await (await fetch(`data:image/png;base64,${base64}`)).blob(),
      );
      const canvas = new OffscreenCanvas(1, 1),
        context = canvas.getContext("2d")!;
      context.drawImage(bitmap, 0, 0);
      const a = context.getImageData(0, 0, 1, 1).data[3];
      bitmap.close();
      return a;
    }, bytes.toString("base64"));
    expect(alpha).toBe(pro ? 0 : 255);
    await page.keyboard.press("Escape");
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
