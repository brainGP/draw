import { expect, test } from "./fixtures";

test.skip(({ browserName }) => browserName !== "chromium");

test("right-clicking a canvas card or row opens its actions", async ({
  page,
  makeUser,
  signIn,
  seedProject,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const ada = await makeUser("Ada");
  await seedProject(ada, { name: "Harbor sketch" });
  await signIn(page, ada);
  await page.goto("/canvas");

  const card = page.getByTestId("project-card").filter({ hasText: "Harbor sketch" });
  await card.click({ button: "right" });
  const menu = page.getByRole("menu", { name: "Actions for Harbor sketch" });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("menuitem")).toHaveText(["Open", "Rename", "Duplicate", "Delete"]);
  await menu.getByRole("menuitem", { name: "Rename" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "List view" }).click();
  await page
    .getByTestId("project-row")
    .filter({ hasText: "Harbor sketch" })
    .click({ button: "right" });
  await expect(page.getByRole("menu", { name: "Actions for Harbor sketch" })).toBeVisible();
});

test("tools show their shortcut on hover, and shortcuts can be changed", async ({
  page,
  makeUser,
  signIn,
  seedProject,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const ada = await makeUser("Ada");
  const id = await seedProject(ada, { name: "Keys", canvasWidth: 800, canvasHeight: 600 });
  await signIn(page, ada);
  await page.goto(`/canvas/${id}`);
  const ws = page.getByTestId("workspace");
  await expect(ws).toHaveAttribute("data-status", "ready", { timeout: 45_000 });

  // Hover hint: label and keys.
  await page.getByRole("button", { name: "Eraser (E)" }).hover();
  await expect(page.getByRole("tooltip")).toContainText("Eraser");
  await expect(page.getByRole("tooltip").locator("kbd")).toHaveText(["E"]);

  // New layer shortcut.
  await expect(page.getByTestId("layer-row")).toHaveCount(1);
  await page.mouse.move(640, 400);
  await page.keyboard.press("n");
  await expect(page.getByTestId("layer-row")).toHaveCount(2);

  // Open the editor with "?" and give the eraser "R".
  await page.keyboard.press("Shift+Slash");
  const dialog = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await expect(dialog).toBeVisible();
  await dialog.getByTestId("shortcut-eraser").click();
  await page.keyboard.press("r");
  await expect(dialog.getByTestId("shortcut-eraser")).toHaveText("R");
  // Taking "B" from the brush moves it, and says so.
  await dialog.getByTestId("shortcut-eraser").click();
  await page.keyboard.press("b");
  await expect(dialog.getByText(/Moved from Brush/)).toBeVisible();
  await expect(dialog.getByTestId("shortcut-brush")).toHaveText("None");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  await page.keyboard.press("b");
  await expect(ws).toHaveAttribute("data-tool", "eraser");
  await expect(page.getByRole("button", { name: "Eraser (B)" })).toBeVisible();

  // Kept on this device after a reload, then reset.
  await page.reload();
  await expect(ws).toHaveAttribute("data-status", "ready", { timeout: 45_000 });
  // The shortcuts button sits in the bottom-left corner.
  const keysBox = (await page.getByTestId("shortcuts-button").boundingBox())!;
  const vp = page.viewportSize()!;
  expect(keysBox.x).toBeLessThan(80);
  expect(keysBox.y + keysBox.height).toBeGreaterThan(vp.height - 80);
  await page.getByTestId("shortcuts-button").click();
  await expect(dialog.getByTestId("shortcut-eraser")).toHaveText("B");
  await dialog.getByRole("button", { name: "Reset all" }).click();
  await expect(dialog.getByTestId("shortcut-brush")).toHaveText("B");
  await expect(dialog.getByTestId("shortcut-eraser")).toHaveText("E");
});
