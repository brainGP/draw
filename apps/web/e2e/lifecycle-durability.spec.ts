import { expect, test } from "./fixtures";
import type { Page } from "@playwright/test";

const ready = (page: Page) =>
  expect(page.getByTestId("workspace")).toHaveAttribute("data-status", "ready", { timeout: 45000 });
const count = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { __dtStudio: { opCount(): number } }).__dtStudio.opCount(),
  );
const stroke = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { __dtStudio: { lastStroke(): unknown } }).__dtStudio.lastStroke(),
  );

test("failed remote saves survive real IndexedDB reload and reconnect without duplicate artwork", async ({
  page,
  browser,
  db,
  makeUser,
  signIn,
  seedProject,
}) => {
  const user = await makeUser("OfflineLifecycle");
  const id = await seedProject(user, {
    name: "Offline lifecycle",
    canvasWidth: 800,
    canvasHeight: 600,
  });
  await signIn(page, user);
  await page.goto(`/canvas/${id}?e2e=1`);
  await ready(page);
  await expect.poll(() => db.collection("canvasdocs").countDocuments({ _id: id })).toBe(1);
  let failed = 0;
  await page.route(`**/api/projects/${id}/updates`, (route) => {
    failed++;
    return route.fulfill({ status: 503 });
  });
  const box = (await page.getByTestId("artboard").boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.5);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.5, { steps: 12 });
  await page.mouse.up();
  await expect.poll(() => count(page)).toBe(1);
  await expect.poll(() => failed).toBeGreaterThan(0);
  await expect(page.getByTestId("save-status")).toHaveAttribute("data-state", "saved");
  const before = await stroke(page);
  expect(before).not.toBeNull();
  const unsent = () =>
    page.evaluate((projectId) => localStorage.getItem(`dt-unsent:${projectId}`), id.toString());
  expect(await unsent()).toBe("1");
  await page.reload(); // server stays stale, local IndexedDB contains the stroke
  await ready(page);
  await expect.poll(() => count(page)).toBe(1);
  expect(await stroke(page)).toEqual(before);
  expect(await unsent()).toBe("1");
  await page.unroute(`**/api/projects/${id}/updates`);
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect.poll(unsent, { timeout: 40000 }).toBeNull();
  const context = await browser.newContext();
  try {
    const fresh = await context.newPage();
    await signIn(fresh, user);
    await fresh.goto(`/canvas/${id}?e2e=1`);
    await ready(fresh);
    await expect.poll(() => count(fresh)).toBe(1);
    expect(await stroke(fresh)).toEqual(before);
    await page.reload();
    await ready(page);
    expect(await count(page)).toBe(1);
    expect(await unsent()).toBeNull();
  } finally {
    await context.close();
  }
});
