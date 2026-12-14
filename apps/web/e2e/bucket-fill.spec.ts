import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

/**
 * Paint bucket: fills the area under the tap (judged on everything visible) on the selected
 * layer, stops at lines, blends the two colours for gradients, and undoes in one step.
 */
test.skip(({ browserName }) => browserName !== "chromium", "covered in Chromium");
test.use({ viewport: { width: 1280, height: 800 } });

const handle = <T>(page: Page, fn: string, ...args: number[]) =>
  page.evaluate(
    ([f, a]) =>
      (
        (window as unknown as { __dtStudio: Record<string, (...x: number[]) => unknown> })
          .__dtStudio[f as string] as (...x: number[]) => T
      )(...(a as number[])),
    [fn, args] as const,
  ) as Promise<T>;
const at = async (page: Page, x: number, y: number) =>
  (await handle<{ x: number; y: number }>(page, "toClient", x, y))!;
const colour = (page: Page, x: number, y: number) => handle<number | null>(page, "colorAt", x, y);
const rgb = (c: number | null) => [(c! >> 16) & 255, (c! >> 8) & 255, c! & 255];
const near = (c: number | null, want: number, tol = 6) =>
  rgb(c).every((v, i) => Math.abs(v - rgb(want)[i]) <= tol);

async function setHex(page: Page, value: string) {
  const input = page.getByLabel("Hex").first();
  await input.fill(value);
  await input.blur();
}

test("paint bucket fills inside lines, blends gradients and undoes in one step", async ({
  page,
  makeUser,
  signIn,
  seedProject,
}) => {
  const ada = await makeUser("Ada");
  const id = await seedProject(ada, { name: "Bucket", canvasWidth: 800, canvasHeight: 600 });
  await signIn(page, ada);
  await page.goto(`/canvas/${id}?e2e=1`);
  await expect(page.getByTestId("workspace")).toHaveAttribute("data-status", "ready", {
    timeout: 45_000,
  });

  // A thick black wall down the middle, from edge to edge.
  await page.getByTestId("brush-menu").filter({ visible: true }).click();
  await page.getByRole("menuitem", { name: /^Pens & ink/ }).click();
  await page.getByRole("menuitem", { name: /^Ink pen/ }).click();
  await page.getByRole("slider", { name: /Size/ }).fill(String(Math.sqrt(24)));
  const top = await at(page, 400, -30);
  const bottom = await at(page, 400, 630);
  await page.mouse.move(top.x, top.y);
  await page.mouse.down();
  for (let i = 1; i <= 30; i++) await page.mouse.move(top.x, top.y + ((bottom.y - top.y) * i) / 30);
  await page.mouse.up();
  await expect.poll(() => handle<number>(page, "opCount")).toBe(1);

  // G: the paint bucket, with a hint on hover.
  await page.keyboard.press("g");
  const bucket = page.getByRole("button", { name: "Paint bucket (G)" });
  await expect(bucket).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("radio", { name: /Solid/ })).toHaveAttribute("aria-checked", "true");

  await setHex(page, "#ff3366");
  const left = await at(page, 200, 300);
  await page.mouse.click(left.x, left.y);
  await expect.poll(() => handle<number>(page, "opCount")).toBeGreaterThan(1);
  expect(near(await colour(page, 200, 300), 0xff3366)).toBe(true);
  expect(near(await colour(page, 20, 20), 0xff3366)).toBe(true);
  expect(near(await colour(page, 600, 300), 0xffffff)).toBe(true); // the wall stopped it
  expect(near(await colour(page, 400, 300), 0x101014, 24)).toBe(true); // the wall itself stays

  // One undo removes the whole fill, and the Undo button knows it.
  const undo = page.getByRole("button", { name: /^Undo/ });
  await expect(undo).toBeEnabled();
  await undo.click();
  await expect.poll(() => handle<number>(page, "opCount")).toBe(1);
  expect(near(await colour(page, 200, 300), 0xffffff)).toBe(true);

  // Gradient: the colour at the top blends into the second colour at the bottom.
  await page.getByRole("radio", { name: /Gradient/ }).click();
  await page
    .getByRole("button", { name: /^Secondary colour/ })
    .first()
    .click(); // swap
  await setHex(page, "#2255ff"); // primary now blue, secondary pink
  const right = await at(page, 600, 300);
  await page.mouse.click(right.x, right.y);
  await expect.poll(() => handle<number>(page, "opCount")).toBeGreaterThan(1);
  const t = rgb(await colour(page, 600, 4));
  const b = rgb(await colour(page, 600, 596));
  expect(t[2]).toBeGreaterThan(200); // blue at the top
  expect(b[0]).toBeGreaterThan(200); // pink at the bottom
  expect(b[2]).toBeLessThan(160);
  expect(near(await colour(page, 200, 300), 0xffffff)).toBe(true);

  // Settings fold away under the sliders button and are kept on this device.
  await page.getByTestId("fill-options").click();
  const soft = page.getByRole("slider", { name: /Soft edge/ });
  await soft.fill("6");
  await expect(soft).toHaveValue("6");
  await page.keyboard.press("Escape");
  await page.reload();
  await expect(page.getByTestId("workspace")).toHaveAttribute("data-status", "ready", {
    timeout: 45_000,
  });
  await page.keyboard.press("g");
  await expect(page.getByRole("radio", { name: /Gradient/ })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await page.getByTestId("fill-options").click();
  await expect(page.getByRole("slider", { name: /Soft edge/ })).toHaveValue("6");
});

async function openCanvas(page: Page, id: { toString(): string }) {
  await page.goto(`/canvas/${id}?e2e=1`);
  await expect(page.getByTestId("workspace")).toHaveAttribute("data-status", "ready", {
    timeout: 45_000,
  });
}

test("paint bucket closes small gaps: a circle that isn't quite closed fills inside only", async ({
  page,
  makeUser,
  signIn,
  seedProject,
}) => {
  const ada = await makeUser("Ada");
  const id = await seedProject(ada, { name: "Blank", canvasWidth: 800, canvasHeight: 600 });
  await signIn(page, ada);
  await openCanvas(page, id);
  await page.getByRole("slider", { name: /Size/ }).fill(String(Math.sqrt(8)));
  // A circle with an opening on its right (~14 px, more where the ink tapers at the ends).
  const pts: { x: number; y: number }[] = [];
  for (let i = 0; i <= 64; i++) {
    const a = 0.044 + (i / 64) * (Math.PI * 2 - 0.088); // ends ~14 px apart
    pts.push(await at(page, 400 + Math.cos(a) * 160, 300 + Math.sin(a) * 160));
  }
  await page.mouse.move(pts[0].x, pts[0].y);
  await page.mouse.down();
  for (const p of pts.slice(1)) await page.mouse.move(p.x, p.y);
  await page.mouse.up();
  await expect.poll(() => handle<number>(page, "opCount")).toBe(1);

  await page.keyboard.press("g");
  await setHex(page, "#33aa55");
  const c = await at(page, 400, 300);
  await page.mouse.click(c.x, c.y);
  await expect.poll(() => handle<number>(page, "opCount")).toBeGreaterThan(1);
  expect(near(await colour(page, 400, 300), 0x33aa55)).toBe(true);
  expect(near(await colour(page, 280, 300), 0x33aa55)).toBe(true); // right up to the line
  expect(near(await colour(page, 40, 40), 0xffffff)).toBe(true); // the background stays
  expect(near(await colour(page, 760, 560), 0xffffff)).toBe(true);

  // With gap closing off, the same tap leaks out (the old behaviour, still available).
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => handle<number>(page, "opCount")).toBe(1);
  await page.getByTestId("fill-options").click();
  await page.getByRole("slider", { name: /Close gaps/ }).fill("0");
  await expect(page.getByRole("slider", { name: /Close gaps/ })).toHaveAttribute(
    "aria-valuetext",
    "Off",
  );
  await page.getByTestId("fill-options").click();
  await expect(page.getByRole("slider", { name: /Close gaps/ })).toBeHidden();
  await page.mouse.click(c.x, c.y);
  await expect.poll(() => handle<number>(page, "opCount")).toBeGreaterThan(1);
  expect(near(await colour(page, 40, 40), 0x33aa55)).toBe(true);
});

test("blend pen glides between the two colours along the stroke", async ({
  page,
  makeUser,
  signIn,
  seedProject,
}) => {
  const ada = await makeUser("Ada");
  const id = await seedProject(ada, { name: "Blank", canvasWidth: 800, canvasHeight: 600 });
  await signIn(page, ada);
  await openCanvas(page, id);
  await setHex(page, "#0000ff");
  await page
    .getByRole("button", { name: /^Secondary colour/ })
    .first()
    .click(); // swap
  await setHex(page, "#ff0000"); // colour red, second colour blue
  await page.getByTestId("brush-menu").filter({ visible: true }).click();
  await page.getByRole("menuitem", { name: /^Paint/ }).click();
  await page.getByRole("menuitem", { name: /^Blend pen/ }).click();
  await expect(page.getByTestId("brush-menu").filter({ visible: true })).toContainText("Blend pen");
  // One long, slow stroke left to right: 480 canvas px is a full colour change.
  const from = await at(page, 100, 300);
  const to = await at(page, 700, 300);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (let i = 1; i <= 60; i++) await page.mouse.move(from.x + ((to.x - from.x) * i) / 60, from.y);
  await page.mouse.up();
  await expect.poll(() => handle<number>(page, "opCount")).toBe(1);
  const start = rgb(await colour(page, 110, 300));
  const middle = rgb(await colour(page, 340, 300));
  const end = rgb(await colour(page, 580, 300));
  expect(start[0]).toBeGreaterThan(start[2] + 80); // red at the start
  expect(end[2]).toBeGreaterThan(end[0] + 80); // blue ~480 px on
  expect(middle[0]).toBeGreaterThan(60); // a blend in between
  expect(middle[2]).toBeGreaterThan(60);
});

test("undoing and redoing a big fill swaps the picture at once: no holes, no patchwork", async ({
  page,
  makeUser,
  signIn,
  seedProject,
}) => {
  const ada = await makeUser("Ada");
  // Big: a fill over all of it touches 256 tiles, each replaying the strokes under it.
  const id = await seedProject(ada, { name: "Big", canvasWidth: 4096, canvasHeight: 4096 });
  await signIn(page, ada);
  await openCanvas(page, id);
  await page.getByRole("slider", { name: /Size/ }).fill(String(Math.sqrt(40)));
  for (let k = 0; k < 6; k++) {
    const a = await at(page, 200 + k * 600, 200);
    const b = await at(page, 3900 - k * 500, 3900);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    for (let i = 1; i <= 20; i++)
      await page.mouse.move(
        a.x + ((b.x - a.x) * i) / 20,
        a.y + ((b.y - a.y) * i) / 20 + (i % 2) * 6,
      );
    await page.mouse.up();
  }
  await expect.poll(() => handle<number>(page, "opCount")).toBe(6);
  await page.keyboard.press("g");
  await setHex(page, "#33aa55");
  const spot = await at(page, 3800, 300);
  await page.mouse.click(spot.x, spot.y);
  await expect.poll(() => handle<number>(page, "opCount")).toBeGreaterThan(6);
  await page.evaluate(() =>
    (window as unknown as { __dtStudio: { whenIdle(): Promise<void> } }).__dtStudio.whenIdle?.(),
  );
  const holes = () =>
    page.evaluate(
      () =>
        (
          window as unknown as { __dtStudio: { stats(): { holes: number } | null } }
        ).__dtStudio.stats()?.holes ?? 0,
    );
  await page.waitForTimeout(300);
  const before = await holes();
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => handle<number>(page, "opCount")).toBe(6);
  await expect.poll(() => colour(page, 3800, 300).then((c) => near(c, 0xffffff))).toBe(true);
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect.poll(() => colour(page, 3800, 300).then((c) => near(c, 0x33aa55))).toBe(true);
  await page.waitForTimeout(300);
  expect(await holes()).toBe(before);
});
