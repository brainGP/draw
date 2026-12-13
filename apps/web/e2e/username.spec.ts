import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

/**
 * Usernames: the required pick after the first sign-in (live checks, the preview), changing
 * it in Profile, and friends seeing it in a room. Plus the login page's providers and the
 * security headers (CSP) not getting in the way of the app.
 */

const dialog = (page: Page, name: RegExp) => page.getByRole("dialog", { name });

test("a new account picks a username first; taken and invalid names are explained", async ({
  page,
  makeUser,
  signIn,
}) => {
  await makeUser("Taken One", { username: "doodle" });
  const fresh = await makeUser("Doodle", { username: null });
  await signIn(page, fresh);
  await page.goto("/canvas");

  const pick = dialog(page, /Pick your username/);
  await expect(pick).toBeVisible();
  const field = pick.getByLabel("Username");
  // The suggestion comes from the name; "doodle" is taken, so it carries a number.
  await expect(field).toHaveValue(/^doodle\d+$/);

  // It's a required step: no close button, Escape and clicks outside do nothing.
  await expect(pick.getByRole("button", { name: "Close" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.mouse.click(5, 5);
  await expect(pick).toBeVisible();

  await field.fill("doodle");
  await expect(pick.getByText("That username is taken")).toBeVisible();
  await field.fill("1doodle");
  await expect(pick.getByText("Start with a letter")).toBeVisible();

  await field.fill("Doodle_Queen");
  await expect(field).toHaveValue("doodle_queen");
  await expect(pick.getByText("@doodle_queen is yours to take")).toBeVisible();
  await expect(pick.getByTestId("username-preview")).toHaveText("doodle_queen");
  await pick.getByRole("button", { name: "Let's draw" }).click();

  await expect(pick).toBeHidden();
  await expect(page.getByText("Hi @doodle_queen! You're all set.")).toBeVisible();
  await expect(page.getByTestId("sidebar-user")).toContainText("@doodle_queen");

  // Picked once: it doesn't ask again.
  await page.reload();
  await expect(page.getByTestId("sidebar-user")).toContainText("@doodle_queen");
  await expect(dialog(page, /Pick your username/)).toHaveCount(0);
});

test("the username can be changed in Profile", async ({ page, makeUser, signIn }) => {
  await signIn(page, await makeUser("Ada"));
  await page.goto("/settings");
  await expect(page.getByTestId("profile-username")).toHaveText("@ada");

  await page.getByRole("button", { name: "Edit" }).click();
  const edit = dialog(page, /Change your username/);
  await expect(edit).toBeVisible();
  await expect(edit.getByText("That's your username now.")).toBeVisible();
  await edit.getByLabel("Username").fill("ada.draws");
  await expect(edit.getByText("@ada.draws is yours to take")).toBeVisible();
  await edit.getByRole("button", { name: "Save username" }).click();

  await expect(edit).toBeHidden();
  await expect(page.getByTestId("profile-username")).toHaveText("@ada.draws");

  // Cancel leaves it as it was.
  await page.getByRole("button", { name: "Edit" }).click();
  await dialog(page, /Change your username/)
    .getByLabel("Username")
    .fill("someone_else");
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByTestId("profile-username")).toHaveText("@ada.draws");
});

test("friends see the username in a room, and a change shows up there", async ({
  browser,
  makeUser,
  signIn,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "two-person flows run in Chromium");
  const host = await makeUser("Ada Lovelace", { username: "ada_paints" });
  const guest = await makeUser("Bob");
  const open = async (u: typeof host) => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await ctx.newPage();
    await signIn(page, u);
    return { page, close: () => ctx.close() };
  };
  const a = await open(host);
  const b = await open(guest);
  try {
    await a.page.goto("/canvas");
    await a.page.getByTestId("start-shared").click();
    await a.page.getByRole("button", { name: "Create room" }).click();
    await a.page.waitForURL(/\/room\/[A-Z0-9]{8}$/);
    const code = a.page.url().split("/room/")[1];

    await b.page.goto(`/room/${code}`);
    await expect(b.page.getByText(/ada_paints/).first()).toBeVisible();
    await b.page.getByRole("button", { name: "Join the room" }).click();
    const room = b.page.getByTestId("waiting-room");
    await expect(room).toContainText("ada_paints");
    await expect(room).not.toContainText("Ada Lovelace");

    // The host renames themself in Profile; the guest's room follows.
    const res = await a.page.request.put("/api/me/username", {
      data: { username: "ada_sketches" },
      headers: { origin: new URL(a.page.url()).origin },
    });
    expect(res.status()).toBe(200);
    await expect(room).toContainText("ada_sketches", { timeout: 15_000 });
  } finally {
    await a.close();
    await b.close();
  }
});

test("login offers every configured provider, Google first", async ({ page }) => {
  // The e2e server has placeholder keys for all three (e2e/global-setup.ts).
  await page.goto("/login");
  const buttons = page.getByRole("button", { name: /^Continue with / });
  await expect(buttons).toHaveText([
    "Continue with Google",
    "Continue with Facebook",
    "Continue with Apple",
  ]);
});

test("security headers are sent and the CSP doesn't block the app", async ({
  page,
  makeUser,
  signIn,
  seedProject,
}) => {
  const violations: string[] = [];
  page.on("console", (m) => {
    if (/Content.Security.Policy|Refused to/i.test(m.text())) violations.push(m.text());
  });
  const res = await page.goto("/");
  const h = res!.headers();
  expect(h["content-security-policy"]).toContain("frame-ancestors 'none'");
  expect(h["cross-origin-opener-policy"]).toBe("same-origin");
  expect(h["x-content-type-options"]).toBe("nosniff");

  const user = await makeUser("Ada");
  await signIn(page, user);
  const project = await seedProject(user, { name: "Headers" });
  await page.goto("/canvas");
  await expect(page.getByText("Headers")).toBeVisible();
  await page.goto(`/canvas/${String(project)}`);
  await expect(page.getByTestId("artboard")).toBeVisible();
  await page.waitForTimeout(1500);
  expect(violations).toEqual([]);
});
