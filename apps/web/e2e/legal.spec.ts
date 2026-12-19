import { expect, test } from "./fixtures";

/**
 * The privacy policy, terms and data-deletion pages (the URLs given to Facebook and Apple),
 * the refund policy (for Paddle), and deleting an account from Profile the way
 * /data-deletion describes.
 */

test("privacy, terms, refunds and data deletion are public, linked and listed", async ({
  page,
  request,
}) => {
  for (const [path, heading] of [
    ["/privacy", "Privacy policy"],
    ["/terms", "Terms of service"],
    ["/refund", "Refund policy"],
    ["/data-deletion", "Delete your data"],
  ] as const) {
    const res = await page.goto(path);
    expect(res?.status(), path).toBe(200);
    await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Legal" })).toBeVisible();
    // Search engines may index them (unlike the signed-in pages).
    await expect(page.locator('meta[name="robots"][content*="noindex"]')).toHaveCount(0);
  }
  const sitemap = await (await request.get("/sitemap.xml")).text();
  for (const p of ["/privacy", "/terms", "/refund"]) expect(sitemap).toContain(p);
  // Indexable on its own too (Facebook and Apple link to it); app/sitemap.ts lists it.
  expect(sitemap).toContain("/data-deletion");

  await page.goto("/");
  await page
    .getByRole("navigation", { name: "Legal" })
    .getByRole("link", { name: "Privacy" })
    .click();
  await expect(page).toHaveURL(/\/privacy$/);
  await page
    .getByRole("navigation", { name: "Legal" })
    .getByRole("link", { name: "Refunds" })
    .click();
  await expect(page).toHaveURL(/\/refund$/);
  await page.goto("/login");
  await expect(page.getByRole("link", { name: "Terms" })).toHaveAttribute("href", "/terms");
});

test("an account is deleted from Profile, with everything in it", async ({
  page,
  makeUser,
  signIn,
  seedProject,
  db,
}) => {
  const ada = await makeUser("Ada");
  await seedProject(ada, { name: "Goodbye canvas" });
  await signIn(page, ada);
  await page.goto("/settings");

  await page.getByRole("button", { name: "Delete account" }).click();
  const dialog = page.getByRole("dialog", { name: "Delete your account?" });
  await expect(dialog).toBeVisible();
  const confirm = dialog.getByRole("button", { name: "Delete everything" });
  await expect(confirm).toBeDisabled();
  await dialog.getByLabel(/Type ada to confirm/).fill("ad");
  await expect(confirm).toBeDisabled();
  await dialog.getByLabel(/Type ada to confirm/).fill("ada");
  await confirm.click();

  await page.waitForURL((u) => u.pathname === "/en");
  expect(await db.collection("users").countDocuments({ _id: ada.id })).toBe(0);
  expect(await db.collection("projects").countDocuments({ ownerId: ada.id })).toBe(0);
  expect(await db.collection("sessions").countDocuments({ userId: ada.id })).toBe(0);
  // Signed out: private pages send them to sign in.
  await page.goto("/canvas");
  await expect(page).toHaveURL(/\/login/);
});

test("login, the legal pages and an invite card lead back home", async ({ page }) => {
  for (const path of [
    "/login",
    "/privacy",
    "/terms",
    "/refund",
    "/data-deletion",
    "/room/ABCD2345",
  ]) {
    await page.goto(path);
    await page.getByRole("link", { name: "Home", exact: true }).first().click();
    await expect(page, path).toHaveURL((u) => u.pathname === "/en");
  }
});
