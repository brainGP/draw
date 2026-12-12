import type { Locator } from "@playwright/test";
import { expect, test } from "./fixtures";

/** Every icon-only button is the same 44 × 44 px (IconButton), on every page. */
test.skip(({ browserName }) => browserName !== "chromium", "covered in Chromium");

async function is44(l: Locator) {
  const b = (await l.boundingBox())!;
  const name = (await l.getAttribute("aria-label")) ?? "button";
  expect(Math.round(b.width), name).toBe(44);
  expect(Math.round(b.height), name).toBe(44);
}

test("icon buttons are 44 px in the workspace and on the canvases page", async ({
  page,
  makeUser,
  signIn,
  seedProject,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const ada = await makeUser("Ada");
  const id = await seedProject(ada, { name: "Sizes" });
  await signIn(page, ada);

  await page.goto("/canvas");
  const card = page.getByTestId("project-card").first();
  await card.hover();
  await is44(card.getByRole("button", { name: /^Actions for/ }));
  await is44(page.getByRole("button", { name: "Grid view" }));

  await page.goto(`/canvas/${id}?e2e=1`);
  await expect(page.getByTestId("workspace")).toHaveAttribute("data-status", "ready", {
    timeout: 45_000,
  });
  await is44(page.getByRole("link", { name: "Back to your canvases" }));
  await is44(page.getByRole("button", { name: /^Undo/ }).first());
  await is44(page.getByTestId("shortcuts-button"));
  await is44(page.getByRole("button", { name: /^Brush/ }).first());
  await is44(page.getByRole("button", { name: /^Swap colours/ }).first());
  await page.keyboard.press("g");
  await is44(page.getByTestId("fill-options"));
});
