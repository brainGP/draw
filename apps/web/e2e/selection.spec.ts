import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

/**
 * The select tool (drag a box, then move, scale, turn; Done is one undo step; Escape
 * cancels), the right-click menu, and pictures added as their own image layer.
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
const near = (c: number | null, want: number, tol = 24) =>
  rgb(c).every((v, i) => Math.abs(v - rgb(want)[i]) <= tol);
const INK = 0x101014;
const WHITE = 0xffffff;

async function drag(page: Page, from: [number, number], to: [number, number], steps = 12) {
  const a = await at(page, ...from);
  const b = await at(page, ...to);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  for (let i = 1; i <= steps; i++)
    await page.mouse.move(a.x + ((b.x - a.x) * i) / steps, a.y + ((b.y - a.y) * i) / steps);
  await page.mouse.up();
}

async function open(page: Page, id: { toString(): string }) {
  await page.goto(`/canvas/${id}?e2e=1`);
  await expect(page.getByTestId("workspace")).toHaveAttribute("data-status", "ready", {
    timeout: 45_000,
  });
}

const done = (page: Page) => page.getByTestId("selection-done").filter({ visible: true });

test("select: drag a box, move, scale and turn; Done is one undo step; Escape cancels", async ({
  page,
  makeUser,
  signIn,
  seedProject,
}) => {
  const ada = await makeUser("Ada");
  const id = await seedProject(ada, { name: "Select", canvasWidth: 800, canvasHeight: 600 });
  await signIn(page, ada);
  await open(page, id);

  // A thick line across the left half.
  await page.getByTestId("brush-menu").filter({ visible: true }).click();
  await page.getByRole("menuitem", { name: /^Pens & ink/ }).click();
  await page.getByRole("menuitem", { name: /^Ink pen/ }).click();
  await page.getByRole("slider", { name: /Size/ }).fill(String(Math.sqrt(16)));
  await drag(page, [100, 300], [300, 300], 20);
  await expect.poll(() => handle<number>(page, "opCount")).toBe(1);
  expect(near(await colour(page, 200, 300), INK)).toBe(true);

  // V: the select tool. A box around the line picks it up.
  await page.keyboard.press("v");
  await expect(page.getByRole("button", { name: "Select (V)" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await drag(page, [80, 250], [320, 350]);
  await expect(page.getByText("1 selected")).toBeVisible();

  // Drag it 300 px right, then Done.
  await drag(page, [200, 300], [500, 300]);
  await done(page).click();
  await expect(page.getByText("1 selected")).toBeHidden();
  await expect.poll(async () => near(await colour(page, 450, 300), INK)).toBe(true);
  expect(near(await colour(page, 200, 300), WHITE)).toBe(true);
  expect(await handle<number>(page, "opCount")).toBe(1);

  // One undo puts it back.
  await page.getByRole("button", { name: /^Undo/ }).click();
  await expect.poll(async () => near(await colour(page, 200, 300), INK)).toBe(true);
  expect(near(await colour(page, 450, 300), WHITE)).toBe(true);

  // Escape: moved but not put down → nothing changes.
  await drag(page, [80, 250], [320, 350]);
  await expect(page.getByText("1 selected")).toBeVisible();
  await drag(page, [200, 300], [200, 500]);
  await page.keyboard.press("Escape");
  await expect(page.getByText("1 selected")).toBeHidden();
  await expect.poll(async () => near(await colour(page, 200, 300), INK)).toBe(true);
  expect(near(await colour(page, 200, 500), WHITE)).toBe(true);

  // Scale: a click on the line selects it; dragging the right edge doubles its length.
  const p = await at(page, 200, 300);
  await page.mouse.click(p.x, p.y);
  await expect(page.getByText("1 selected")).toBeVisible();
  // Drag the bottom-right corner 200 px right: about twice as long (and thick).
  const se = (await handle<{ id: string; x: number; y: number }[]>(page, "selectionHandles")).find(
    (h) => h.id === "se",
  )!;
  const scale = (await at(page, 1, 0)).x - (await at(page, 0, 0)).x;
  await page.mouse.move(se.x, se.y);
  await page.mouse.down();
  for (let i = 1; i <= 12; i++) await page.mouse.move(se.x + (200 * scale * i) / 12, se.y);
  await page.mouse.up();
  await page.keyboard.press("Enter");
  // Scaled from the top-left corner: twice as long, so it now reaches x ≈ 480 (its middle
  // moves down a little, as it doubles in thickness too).
  await expect.poll(async () => near(await colour(page, 440, 308), INK)).toBe(true);
  expect(near(await colour(page, 440, 340), WHITE)).toBe(true);

  // Turn it a quarter with the right-click menu: the line now stands upright.
  await page.mouse.click(p.x, p.y);
  await expect(page.getByText("1 selected")).toBeVisible();
  await page.mouse.click(p.x, p.y, { button: "right" });
  await expect(page.getByTestId("canvas-menu")).toBeVisible();
  await page.getByRole("menuitem", { name: "Rotate 90° right" }).click();
  await page.mouse.click(p.x, p.y, { button: "right" });
  await page.getByTestId("menu-done").click();
  await expect.poll(async () => near(await colour(page, 300, 180), INK)).toBe(true);
  expect(near(await colour(page, 120, 300), WHITE)).toBe(true);

  // Right-click → Delete removes it (and undo brings it back).
  await page.keyboard.press("ControlOrMeta+a");
  await expect(page.getByText("1 selected")).toBeVisible();
  await page.mouse.click(p.x, p.y, { button: "right" });
  // The selection's menu is long: it stays on screen (scrolling if it must).
  const menuBox = (await page.getByTestId("canvas-menu").boundingBox())!;
  expect(menuBox.y).toBeGreaterThanOrEqual(0);
  expect(menuBox.y + menuBox.height).toBeLessThanOrEqual(800);
  await page.getByTestId("menu-delete").click();
  await expect.poll(() => handle<number>(page, "opCount")).toBe(0);
  await page.getByRole("button", { name: /^Undo/ }).click();
  await expect.poll(() => handle<number>(page, "opCount")).toBe(1);
});

test("right-click menu: tools, select all and pick colour, at the pointer", async ({
  page,
  makeUser,
  signIn,
  seedProject,
}) => {
  const ada = await makeUser("Ada");
  const id = await seedProject(ada, { name: "Menu", canvasWidth: 800, canvasHeight: 600 });
  await signIn(page, ada);
  await open(page, id);
  const p = await at(page, 400, 300);
  await page.mouse.click(p.x, p.y, { button: "right" });
  const menu = page.getByTestId("canvas-menu");
  await expect(menu).toBeVisible();
  const box = (await menu.boundingBox())!;
  expect(Math.abs(box.x - p.x)).toBeLessThan(24);
  // Nothing was drawn by the right button.
  expect(await handle<number>(page, "opCount")).toBe(0);
  await page.getByRole("menuitem", { name: "Eraser" }).click();
  await expect(page.getByTestId("workspace")).toHaveAttribute("data-tool", "eraser");
  await page.mouse.click(p.x, p.y, { button: "right" });
  await page.getByRole("menuitem", { name: "Pick colour here" }).click();
  await page.mouse.click(p.x, p.y, { button: "right" });
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
});

test("an image is its own layer: not drawn on, moved and turned, kept after reload", async ({
  page,
  makeUser,
  signIn,
  seedProject,
}) => {
  const ada = await makeUser("Ada");
  const id = await seedProject(ada, { name: "Picture", canvasWidth: 800, canvasHeight: 600 });
  await signIn(page, ada);
  await open(page, id);

  // A 200×100 picture: red left half, blue right half.
  const png = await page.evaluate(async () => {
    const c = new OffscreenCanvas(200, 100);
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = "#ff0000";
    ctx.fillRect(0, 0, 100, 100);
    ctx.fillStyle = "#0000ff";
    ctx.fillRect(100, 0, 100, 100);
    const b = await c.convertToBlob({ type: "image/png" });
    return [...new Uint8Array(await b.arrayBuffer())];
  });
  await page.getByTestId("image-file").setInputFiles({
    name: "swatch.png",
    mimeType: "image/png",
    buffer: Buffer.from(png),
  });

  // A new layer above, named after the file, picked up for placing.
  const rows = page.getByTestId("layer-row");
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toHaveAttribute("data-kind", "image");
  await expect(rows.first()).toContainText("swatch");
  await expect(page.getByText("Image", { exact: true })).toBeVisible();
  await done(page).click();
  // 202 × 102 with its clear ring, centred on 800 × 600 at its own size: (299, 249).
  await expect.poll(async () => near(await colour(page, 340, 300), 0xff0000)).toBe(true);
  expect(near(await colour(page, 460, 300), 0x0000ff)).toBe(true);

  // Brushes don't draw on it.
  const before = await handle<number>(page, "opCount");
  await page.keyboard.press("b");
  await expect(page.getByText("Image layers can't be drawn on.")).toBeVisible();
  await drag(page, [100, 100], [200, 150]);
  expect(await handle<number>(page, "opCount")).toBe(before);

  // Select it (a click anywhere on it picks all of it), move it down 100 px, turn it.
  await page.keyboard.press("v");
  const q = await at(page, 340, 300);
  await page.mouse.click(q.x, q.y);
  await expect(page.getByText("Image", { exact: true })).toBeVisible();
  await drag(page, [340, 300], [340, 400]);
  await done(page).click();
  await expect.poll(async () => near(await colour(page, 340, 400), 0xff0000)).toBe(true);
  expect(near(await colour(page, 340, 300), WHITE)).toBe(true);
  const q2 = await at(page, 340, 400);
  await page.mouse.click(q2.x, q2.y);
  await page.mouse.click(q2.x, q2.y, { button: "right" });
  await page.getByRole("menuitem", { name: "Rotate 90° right" }).click();
  await done(page).click();
  // Turned about its centre (400, 400): red (left) is now on top, blue below.
  await expect.poll(async () => near(await colour(page, 400, 340), 0xff0000)).toBe(true);
  expect(near(await colour(page, 400, 460), 0x0000ff)).toBe(true);

  // "Draw on a new layer" adds one above the picture.
  await page.keyboard.press("b");
  await page.getByRole("button", { name: "Draw on a new layer" }).click();
  await expect(rows).toHaveCount(3);
  await expect(rows.first()).toHaveAttribute("data-kind", "drawing");

  // Saved: after a reload it's all still there.
  await expect(page.getByTestId("save-status")).toHaveAttribute("data-state", "saved");
  await open(page, id);
  await expect(page.getByTestId("layer-row")).toHaveCount(3);
  await expect
    .poll(async () => near(await colour(page, 400, 340), 0xff0000), {
      timeout: 15_000,
    })
    .toBe(true);
});

test("a selection moved off the canvas stays whole: put down there, picked up and brought back", async ({
  page,
  makeUser,
  signIn,
  seedProject,
}) => {
  const ada = await makeUser("Ada");
  const id = await seedProject(ada, { name: "Off canvas", canvasWidth: 800, canvasHeight: 600 });
  await signIn(page, ada);
  await open(page, id);
  await page.getByTestId("brush-menu").filter({ visible: true }).click();
  await page.getByRole("menuitem", { name: /^Pens & ink/ }).click();
  await page.getByRole("menuitem", { name: /^Ink pen/ }).click();
  await page.getByRole("slider", { name: /Size/ }).fill(String(Math.sqrt(16)));
  await drag(page, [100, 300], [300, 300], 20);
  await expect.poll(() => handle<number>(page, "opCount")).toBe(1);

  // Move it 230 px left, so most of it hangs off the canvas, and put it down.
  await page.keyboard.press("v");
  await drag(page, [80, 250], [320, 350]);
  await expect(page.getByText("1 selected")).toBeVisible();
  await drag(page, [200, 300], [-30, 300]);
  await done(page).click();
  await expect.poll(async () => near(await colour(page, 30, 300), INK)).toBe(true);

  // Picked up again, its preview covers the part off the canvas too (it was cut at x = 0,
  // so bringing it back showed nothing there until Done).
  await page.keyboard.press("ControlOrMeta+a");
  await expect(page.getByText("1 selected")).toBeVisible();
  await expect
    .poll(async () => (await handle<({ x: number } | null)[]>(page, "selectionPreview"))[0]?.x ?? 0)
    .toBeLessThan(-100);
  await drag(page, [30, 300], [260, 300]);
  await done(page).click();
  await expect.poll(async () => near(await colour(page, 120, 300), INK)).toBe(true);
  expect(near(await colour(page, 280, 300), INK)).toBe(true);
  expect(await handle<number>(page, "opCount")).toBe(1);
});

test("copy, cut and paste a selection: keyboard and menu", async ({
  page,
  makeUser,
  signIn,
  seedProject,
}) => {
  const ada = await makeUser("Ada");
  const id = await seedProject(ada, { name: "Clipboard", canvasWidth: 800, canvasHeight: 600 });
  await signIn(page, ada);
  await open(page, id);
  await page.getByTestId("brush-menu").filter({ visible: true }).click();
  await page.getByRole("menuitem", { name: /^Pens & ink/ }).click();
  await page.getByRole("menuitem", { name: /^Ink pen/ }).click();
  await page.getByRole("slider", { name: /Size/ }).fill(String(Math.sqrt(16)));
  await drag(page, [100, 300], [300, 300], 20);
  await expect.poll(() => handle<number>(page, "opCount")).toBe(1);

  // Select, copy, let go; paste: a copy, selected, a little down and right of the original.
  await page.keyboard.press("v");
  await drag(page, [80, 250], [320, 350]);
  await expect(page.getByText("1 selected")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+c");
  await page.keyboard.press("Escape");
  await expect(page.getByText("1 selected")).toBeHidden();
  await page.keyboard.press("ControlOrMeta+v");
  await expect.poll(() => handle<number>(page, "opCount")).toBe(2);
  await expect(page.getByText("1 selected")).toBeVisible();
  // Nudge the copy down 100 px (Shift+↓ is 10 px) and put it down: two lines. The paste
  // landed 16 screen px down and right of the original.
  for (let i = 0; i < 10; i++) await page.keyboard.press("Shift+ArrowDown");
  await done(page).click();
  const scale = (await at(page, 1, 0)).x - (await at(page, 0, 0)).x;
  const step = Math.max(4, Math.round(16 / scale));
  await expect.poll(async () => near(await colour(page, 200, 300), INK)).toBe(true);
  await expect.poll(async () => near(await colour(page, 200, 400 + step), INK)).toBe(true);
  expect(near(await colour(page, 200, 300 + step), INK)).toBe(false);

  // Paste from the right-click menu (touch: the Paste button in the select bar).
  const p = await at(page, 600, 100);
  await page.mouse.click(p.x, p.y, { button: "right" });
  await page.getByTestId("menu-paste").click();
  await expect.poll(() => handle<number>(page, "opCount")).toBe(3);
  await done(page).click();

  // Cut: everything goes, one paste brings it all back (on the same spot, moved a little).
  await page.keyboard.press("ControlOrMeta+a");
  await expect(page.getByText("3 selected")).toBeVisible();
  await page.keyboard.press("ControlOrMeta+x");
  await expect.poll(() => handle<number>(page, "opCount")).toBe(0);
  await page.keyboard.press("ControlOrMeta+v");
  await expect.poll(() => handle<number>(page, "opCount")).toBe(3);
  await expect(page.getByText("3 selected")).toBeVisible();
  // Undo takes the paste away, again the cut.
  await done(page).click();
  await page.getByRole("button", { name: /^Undo/ }).click();
  await expect.poll(() => handle<number>(page, "opCount")).toBe(0);
  await page.getByRole("button", { name: /^Undo/ }).click();
  await expect.poll(() => handle<number>(page, "opCount")).toBe(3);
});
