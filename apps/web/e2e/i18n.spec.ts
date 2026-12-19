import { expect, test } from "./fixtures";

/** English and Mongolian: addresses, the language switch, and pages that follow it. */

test("old addresses go to the browser's language, and the choice is remembered", async ({
  browser,
}) => {
  const ctx = await browser.newContext({ locale: "mn-MN" });
  const page = await ctx.newPage();
  await page.goto("/");
  await expect(page).toHaveURL((u) => u.pathname === "/mn");
  await expect(page.locator("html")).toHaveAttribute("lang", "mn");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Хамтдаа онлайнаар зурцгаая.");
  await expect(page.locator('link[rel="alternate"][hreflang="en"]')).toHaveAttribute(
    "href",
    /\/en$/,
  );

  // Switch to English: the same page, and the next unprefixed visit stays English.
  await page.getByTestId("language-menu").click();
  await page.getByTestId("switch-locale-en").click();
  await expect(page).toHaveURL((u) => u.pathname === "/en");
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await page.goto("/login");
  await expect(page).toHaveURL((u) => u.pathname === "/en/login");
  await ctx.close();
});

test("Korean readers get /ko, and every language is one menu away", async ({ browser }) => {
  const ctx = await browser.newContext({ locale: "ko-KR" });
  const page = await ctx.newPage();
  await page.goto("/");
  await expect(page).toHaveURL((u) => u.pathname === "/ko");
  await expect(page.locator("html")).toHaveAttribute("lang", "ko");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("함께 온라인으로 그려요.");
  for (const l of ["en", "mn", "ko"])
    await expect(page.locator(`link[rel="alternate"][hreflang="${l}"]`)).toHaveAttribute(
      "href",
      new RegExp(`/${l}$`),
    );
  await page.getByTestId("language-menu").click();
  await page.getByTestId("switch-locale-mn").click();
  await expect(page).toHaveURL((u) => u.pathname === "/mn");
  await ctx.close();
});

test("signed-out visitors land on sign-in in their language and come back after", async ({
  page,
}) => {
  await page.goto("/mn/canvas?view=trash");
  await expect(page).toHaveURL(
    (u) =>
      u.pathname === "/mn/login" && u.searchParams.get("callbackUrl") === "/mn/canvas?view=trash",
  );
  await expect(page.getByRole("heading", { name: "Сайн байна уу!" })).toBeVisible();
});

test("the canvases page and its dialogs follow the language", async ({
  page,
  makeUser,
  signIn,
}) => {
  const user = await makeUser("Mongolian Reader");
  await signIn(page, user);
  await page.goto("/mn/canvas");
  await expect(page.getByRole("heading", { name: "Бүх канвас" })).toBeVisible();
  await page.getByRole("button", { name: "Шинэ канвас" }).first().click();
  const dialog = page.getByRole("dialog", { name: "Шинэ канвас" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Канвас үүсгэх" })).toBeVisible();
  await dialog.getByRole("button", { name: "Болих" }).click();
  await expect(dialog).toBeHidden();

  // Links inside the app keep the language.
  await page.getByRole("link", { name: "Профайл" }).first().click();
  await expect(page).toHaveURL((u) => u.pathname === "/mn/settings");
});

test("legal pages say they are in English only on the Mongolian site", async ({ page }) => {
  await page.goto("/mn/privacy");
  await expect(page.getByTestId("legal-english-only")).toBeVisible();
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", /\/en\/privacy$/);
  await page.goto("/en/privacy");
  await expect(page.getByTestId("legal-english-only")).toHaveCount(0);
});

test("the header, content and footer share one width on public pages", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  for (const path of ["/en", "/en/draw-together", "/en/privacy"]) {
    await page.goto(path);
    const header = (await page.locator("header").first().boundingBox())!;
    const footer = (await page.locator("footer").last().boundingBox())!;
    expect([footer.x, footer.width], path).toEqual([header.x, header.width]);
    if (path !== "/en") {
      const main = (await page.locator("main").first().boundingBox())!;
      expect([main.x, main.width], path).toEqual([header.x, header.width]);
    }
  }
});

test("profile shows the languages as one control, the current one selected", async ({
  page,
  makeUser,
  signIn,
}) => {
  await signIn(page, await makeUser("Picker"));
  await page.setViewportSize({ width: 375, height: 800 });
  await page.goto("/mn/settings");
  const picker = page.getByTestId("language-picker");
  await expect(picker.getByTestId("pick-locale-mn")).toHaveAttribute("aria-current", "true");
  const box = (await picker.boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(375);
  await picker.getByTestId("pick-locale-ko").click();
  await expect(page).toHaveURL((u) => u.pathname === "/ko/settings");
  await expect(page.getByTestId("pick-locale-ko")).toHaveAttribute("aria-current", "true");
});
