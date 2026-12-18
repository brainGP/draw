import { expect, test } from "./fixtures";

/**
 * Pop-ups close as they were (no bare heading left on screen while they animate away), and
 * "Hide tools" (Tab or the top bar's eye) tucks the drawing screen's tools away, remembered
 * on this device.
 */
test.skip(({ browserName }) => browserName !== "chromium", "covered in Chromium");
test.use({ viewport: { width: 1280, height: 800 } });

test("the New canvas dialog keeps its form while it animates closed", async ({
  page,
  makeUser,
  signIn,
}) => {
  const ada = await makeUser("Ada");
  await signIn(page, ada);
  await page.goto("/canvas");
  await page.getByRole("button", { name: "New canvas" }).first().click();
  const dialog = page.getByRole("dialog", { name: "New canvas" });
  await expect(dialog.getByLabel("Name")).toBeVisible();
  // Close, then look at the very next frames: while the dialog is still on screen, its form
  // must be too (it used to vanish at once, leaving the title and description behind).
  const frames = await page.evaluate(async () => {
    const out: { present: boolean; form: boolean }[] = [];
    document
      .querySelector<HTMLButtonElement>('[role="dialog"] button[aria-label="Close"]')!
      .click();
    for (let i = 0; i < 12; i++) {
      await new Promise((r) => requestAnimationFrame(r));
      const d = document.querySelector('[role="dialog"]');
      out.push({ present: Boolean(d), form: Boolean(d?.querySelector("form")) });
    }
    return out;
  });
  expect(frames[0].present).toBe(true);
  for (const f of frames) if (f.present) expect(f.form).toBe(true);
  await expect(dialog).toBeHidden();
});

test("hide tools with Tab or the eye button, remembered after a reload", async ({
  page,
  makeUser,
  signIn,
  seedProject,
}) => {
  const ada = await makeUser("Ada");
  const id = await seedProject(ada, { name: "Hide", canvasWidth: 800, canvasHeight: 600 });
  await signIn(page, ada);
  const open = async () => {
    await page.goto(`/canvas/${id}?e2e=1`);
    await expect(page.getByTestId("workspace")).toHaveAttribute("data-status", "ready", {
      timeout: 45_000,
    });
  };
  await open();
  const rail = page.getByRole("navigation", { name: "Tools" });
  const panels = page.getByRole("complementary", { name: "Panels" });
  await expect(rail).toBeVisible();
  await expect(panels).toBeVisible();

  // Shift+Tab moves focus as usual; Tab with nothing focused hides the tools.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press("Tab");
  await expect(page.locator("html")).toHaveAttribute("data-ui", "hidden");
  await expect(rail).toBeHidden();
  await expect(panels).toBeHidden();
  await expect(page.getByTestId("toggle-ui")).toHaveAttribute("aria-pressed", "true");
  // The top bar stays, with Undo and the way back.
  await expect(page.getByRole("button", { name: /^Undo/ })).toBeVisible();

  // Still hidden after a reload, and without a flash of the tools before React loads.
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-ui", "hidden");
  await expect(rail).toBeHidden();
  await expect(page.getByTestId("workspace")).toHaveAttribute("data-status", "ready", {
    timeout: 45_000,
  });

  await page.getByTestId("toggle-ui").click();
  await expect(page.locator("html")).not.toHaveAttribute("data-ui", "hidden");
  await expect(rail).toBeVisible();
  await expect(panels).toBeVisible();
});
