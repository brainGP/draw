import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

/**
 * Selecting across layers (the default) or on one layer, dragging layers into a new order,
 * and line smoothing (steadier, leaner strokes; the setting is kept).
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
const names = async (page: Page) =>
  (await handle<{ name: string; ops: number }[]>(page, "layerOps")).map((l) => l.name);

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

test("select picks from every layer by default, or keeps to the current one", async ({
  page,
  makeUser,
  signIn,
  seedProject,
}) => {
  const ada = await makeUser("Ada");
  const id = await seedProject(ada, { name: "Layers", canvasWidth: 800, canvasHeight: 600 });
  await signIn(page, ada);
  await open(page, id);
  await page.getByRole("slider", { name: /Size/ }).fill(String(Math.sqrt(16)));

  // One line on Layer 1, one on a new layer above it.
  await drag(page, [100, 200], [300, 200], 16);
  await page.getByRole("button", { name: "Add layer" }).click();
  await expect.poll(() => names(page)).toEqual(["Layer 2", "Layer 1"]);
  await drag(page, [100, 300], [300, 300], 16);
  await expect
    .poll(() => handle<{ ops: number }[]>(page, "layerOps"))
    .toEqual([
      { name: "Layer 2", ops: 1 },
      { name: "Layer 1", ops: 1 },
    ]);

  // All layers (the default): a box around both picks both.
  await page.keyboard.press("v");
  await expect(page.getByRole("radio", { name: "All layers" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await drag(page, [80, 150], [320, 350]);
  await expect(page.getByText("2 selected · 2 layers")).toBeVisible();
  await drag(page, [200, 250], [500, 250]);
  await page.getByTestId("selection-done").filter({ visible: true }).click();
  for (const y of [200, 300]) {
    await expect.poll(async () => near(await colour(page, 450, y), INK)).toBe(true);
    expect(near(await colour(page, 200, y), WHITE)).toBe(true);
  }
  // Each stayed on its own layer; one undo puts both back.
  expect(await handle<{ ops: number }[]>(page, "layerOps")).toEqual([
    { name: "Layer 2", ops: 1 },
    { name: "Layer 1", ops: 1 },
  ]);
  await page.getByRole("button", { name: /^Undo/ }).first().click();
  for (const y of [200, 300])
    await expect.poll(async () => near(await colour(page, 200, y), INK)).toBe(true);

  // This layer: the same box picks only what's on Layer 2 (the current one).
  await page.getByRole("radio", { name: "This layer" }).click();
  await drag(page, [80, 150], [320, 350]);
  await expect(page.getByText("1 selected", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByText("1 selected", { exact: true })).toBeHidden();
  // The choice is kept.
  await page.reload();
  await expect(page.getByTestId("workspace")).toHaveAttribute("data-status", "ready", {
    timeout: 45_000,
  });
  await page.keyboard.press("v");
  await expect(page.getByRole("radio", { name: "This layer" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
});

test("layers are dragged into a new order, in one undo step", async ({
  page,
  makeUser,
  signIn,
  seedProject,
}) => {
  const ada = await makeUser("Ada");
  const id = await seedProject(ada, { name: "Order", canvasWidth: 800, canvasHeight: 600 });
  await signIn(page, ada);
  await open(page, id);
  await page.getByRole("button", { name: "Add layer" }).click();
  await page.getByRole("button", { name: "Add layer" }).click();
  await expect.poll(() => names(page)).toEqual(["Layer 3", "Layer 2", "Layer 1"]);

  // Drag Layer 1 (bottom) to the top, once the rows have finished gliding into place.
  const rows = page.getByTestId("layer-row");
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter(
          (a) =>
            a.effect &&
            "target" in a.effect &&
            (a.effect as KeyframeEffect).target?.closest?.("[data-layer-id]"),
        )
        .map((a) => a.finished),
    ),
  );
  const grip = rows.nth(2).getByTestId("layer-grip");
  const g = (await grip.boundingBox())!;
  const top = (await rows.nth(0).boundingBox())!;
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
  await page.mouse.down();
  const dy = top.y - g.y;
  for (let i = 1; i <= 10; i++)
    await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2 + (dy * i) / 10);
  // While dragging, the others make room.
  await expect(page.getByTestId("layer-list")).toHaveAttribute("data-dragging", "true");
  await page.mouse.up();
  await expect.poll(() => names(page)).toEqual(["Layer 1", "Layer 3", "Layer 2"]);
  await expect(rows.first()).toContainText("Layer 1");

  await page.getByRole("button", { name: /^Undo/ }).first().click();
  await expect.poll(() => names(page)).toEqual(["Layer 3", "Layer 2", "Layer 1"]);

  // From the keyboard: the grip moves its layer with ↑ ↓.
  await rows.nth(1).getByTestId("layer-grip").focus();
  await page.keyboard.press("ArrowUp");
  await expect.poll(() => names(page)).toEqual(["Layer 2", "Layer 3", "Layer 1"]);
});

test("line smoothing makes a shaky line steadier and leaner; the setting is kept", async ({
  page,
  makeUser,
  signIn,
  seedProject,
}) => {
  const ada = await makeUser("Ada");
  const id = await seedProject(ada, { name: "Smooth", canvasWidth: 800, canvasHeight: 600 });
  await signIn(page, ada);
  await open(page, id);

  const shaky = async (y: number) => {
    const a = await at(page, 100, y);
    const b = await at(page, 600, y);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    for (let i = 1; i <= 100; i++)
      await page.mouse.move(a.x + ((b.x - a.x) * i) / 100, a.y + (i % 2 ? 1.6 : -1.6));
    await page.mouse.up();
    await expect
      .poll(
        async () => (await handle<{ samples: number } | null>(page, "lastStroke"))?.samples ?? 0,
      )
      .toBeGreaterThan(0);
    return (await handle<{ samples: number; stray: number }>(page, "lastStroke"))!;
  };
  const button = page.getByTestId("smoothing-button");
  await expect(button).toHaveAttribute("aria-label", "Line smoothing: 40%");

  await button.click();
  await page.getByRole("button", { name: "Off", exact: true }).click();
  await expect(button).toHaveAttribute("aria-label", "Line smoothing: off");
  await page.keyboard.press("Escape");
  const off = await shaky(200);

  await button.click();
  await page.getByRole("button", { name: "Strong", exact: true }).click();
  await page.keyboard.press("Escape");
  const strong = await shaky(400);
  expect(strong.samples).toBeLessThan(off.samples / 2);
  expect(strong.stray).toBeLessThan(off.stray);

  await page.reload();
  await expect(page.getByTestId("workspace")).toHaveAttribute("data-status", "ready", {
    timeout: 45_000,
  });
  await expect(page.getByTestId("smoothing-button")).toHaveAttribute(
    "aria-label",
    "Line smoothing: 80%",
  );
});

test("Delete removes the layer picked in Layers, with Undo; not while working on the canvas", async ({
  page,
  makeUser,
  signIn,
  seedProject,
}) => {
  const ada = await makeUser("Ada");
  const id = await seedProject(ada, { name: "Delete", canvasWidth: 800, canvasHeight: 600 });
  await signIn(page, ada);
  await open(page, id);
  await page.getByRole("button", { name: "Add layer" }).click();
  await page.getByRole("button", { name: "Add layer" }).click();
  await expect.poll(() => names(page)).toEqual(["Layer 3", "Layer 2", "Layer 1"]);
  const rows = page.getByTestId("layer-row");

  // Pick Layer 2 in the panel, press Delete: it goes, with an Undo.
  await rows.nth(1).getByRole("button", { name: "Layer 2", exact: true }).click();
  await expect(rows.nth(1)).toHaveAttribute("data-picked", "true");
  await page.keyboard.press("Delete");
  await expect.poll(() => names(page)).toEqual(["Layer 3", "Layer 1"]);
  await expect(page.getByText("Deleted “Layer 2”.")).toBeVisible();
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect.poll(() => names(page)).toEqual(["Layer 3", "Layer 2", "Layer 1"]);

  // Backspace works the same.
  await rows.nth(0).getByRole("button", { name: "Layer 3", exact: true }).click();
  await page.keyboard.press("Backspace");
  await expect.poll(() => names(page)).toEqual(["Layer 2", "Layer 1"]);

  // Drawing on the canvas puts the keyboard back on the canvas: Delete leaves layers alone.
  const a = await at(page, 300, 300);
  await page.mouse.click(a.x, a.y);
  await expect(page.locator('[data-picked="true"]')).toHaveCount(0);
  await page.keyboard.press("Delete");
  await page.waitForTimeout(200);
  expect(await names(page)).toEqual(["Layer 2", "Layer 1"]);

  // ⌘/Ctrl+Delete deletes the current layer from anywhere; so does the canvas menu.
  await page.keyboard.press("ControlOrMeta+Delete");
  await expect.poll(() => names(page)).toEqual(["Layer 1"]);
  await page.getByRole("button", { name: /^Undo/ }).first().click();
  await expect.poll(() => names(page)).toEqual(["Layer 2", "Layer 1"]);
  await page.mouse.click(a.x, a.y, { button: "right" });
  // (Undo brought Layer 2 back; Layer 1 is still the current one.)
  await page.getByTestId("menu-delete-layer").click();
  await expect.poll(() => names(page)).toEqual(["Layer 2"]);

  // The last layer stays.
  await rows.nth(0).getByRole("button", { name: "Layer 2", exact: true }).click();
  await page.keyboard.press("Delete");
  await expect(page.getByText("A canvas needs at least one layer.")).toBeVisible();
  expect(await names(page)).toEqual(["Layer 2"]);
});

test("eraser erases the selected layer by default, or every layer at once (one undo)", async ({
  page,
  makeUser,
  signIn,
  seedProject,
}) => {
  const ada = await makeUser("Ada");
  const id = await seedProject(ada, { name: "Erase", canvasWidth: 800, canvasHeight: 600 });
  await signIn(page, ada);
  await open(page, id);
  await page.getByRole("slider", { name: /Size/ }).fill(String(Math.sqrt(16)));
  // A line on Layer 1 and one on Layer 2, both crossing x = 400.
  await drag(page, [100, 200], [700, 200], 16);
  await page.getByRole("button", { name: "Add layer" }).click();
  await expect.poll(() => names(page)).toEqual(["Layer 2", "Layer 1"]);
  await drag(page, [100, 300], [700, 300], 16);
  for (const y of [200, 300])
    await expect.poll(async () => near(await colour(page, 400, y), INK)).toBe(true);

  // The eraser starts on "This layer": a vertical swipe through both lines only cuts Layer 2's.
  await page.keyboard.press("e");
  const reach = page.getByTestId("erase-reach").filter({ visible: true });
  await expect(reach.getByRole("radio", { name: "This layer" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await page.getByRole("slider", { name: /Size/ }).fill(String(Math.sqrt(60)));
  await drag(page, [400, 120], [400, 380], 16);
  await expect.poll(async () => near(await colour(page, 400, 300), WHITE)).toBe(true);
  expect(near(await colour(page, 400, 200), INK)).toBe(true);

  // All layers: the next swipe cuts both lines, one op per layer, in one undo step.
  await reach.getByRole("radio", { name: "All layers" }).click();
  await expect(reach.getByRole("radio", { name: "All layers" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await drag(page, [550, 120], [550, 380], 16);
  for (const y of [200, 300])
    await expect.poll(async () => near(await colour(page, 550, y), WHITE)).toBe(true);
  expect(await handle<{ ops: number }[]>(page, "layerOps")).toEqual([
    { name: "Layer 2", ops: 3 },
    { name: "Layer 1", ops: 2 },
  ]);
  await page.getByRole("button", { name: /^Undo/ }).first().click();
  for (const y of [200, 300])
    await expect.poll(async () => near(await colour(page, 550, y), INK)).toBe(true);
  expect(near(await colour(page, 400, 300), WHITE)).toBe(true); // the first swipe stays

  // A hidden layer is left alone.
  await page.getByRole("button", { name: /^Redo/ }).first().click();
  await page.getByRole("button", { name: "Hide Layer 1" }).click();
  await drag(page, [250, 120], [250, 380], 16);
  await page.getByRole("button", { name: "Show Layer 1" }).click();
  await expect.poll(async () => near(await colour(page, 250, 200), INK)).toBe(true);
  expect(near(await colour(page, 250, 300), WHITE)).toBe(true);

  // The choice is kept in this browser.
  await page.reload();
  await expect(page.getByTestId("workspace")).toHaveAttribute("data-status", "ready", {
    timeout: 45_000,
  });
  await page.keyboard.press("e");
  await expect(
    page
      .getByTestId("erase-reach")
      .filter({ visible: true })
      .getByRole("radio", { name: "All layers" }),
  ).toHaveAttribute("aria-checked", "true");
});

test("settings kept in this browser load without a hydration mismatch", async ({
  page,
  makeUser,
  signIn,
  seedProject,
}) => {
  const ada = await makeUser("Ada");
  const id = await seedProject(ada, { name: "Kept", canvasWidth: 800, canvasHeight: 600 });
  await signIn(page, ada);
  await open(page, id);
  // Smoothing off, eraser on all layers, select on this layer, gradient fills: all differ
  // from what the server renders.
  await page.evaluate(() => {
    localStorage.setItem("dt-smoothing-v1", "0");
    localStorage.setItem("dt-erase-all-v1", "1");
    localStorage.setItem("dt-select-scope-v1", "layer");
  });
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(e.message));
  await page.reload();
  await expect(page.getByTestId("workspace")).toHaveAttribute("data-status", "ready", {
    timeout: 45_000,
  });
  await expect(page.getByTestId("smoothing-button").filter({ visible: true })).toHaveText("Off");
  await page.keyboard.press("e");
  await expect(
    page
      .getByTestId("erase-reach")
      .filter({ visible: true })
      .getByRole("radio", { name: "All layers" }),
  ).toHaveAttribute("aria-checked", "true");
  // React reports a mismatch as "Hydration failed…" (development) or error #418 (production).
  expect(errors.filter((e) => /hydrat|#418|#423|#425/i.test(e))).toEqual([]);
});
