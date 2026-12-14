import { expect, test } from "./fixtures";

const SHOTS = "/private/tmp/claude-501/s/161812137651/scratchpad";

test.skip(({ browserName }) => browserName !== "chromium", "covered in Chromium");

test("brush menu: families open their brushes beside them, and every brush draws", async ({
  page,
  makeUser,
  signIn,
  seedProject,
}) => {
  test.setTimeout(150_000);
  const ada = await makeUser("Ada");
  const id = await seedProject(ada, { name: "Brushes", canvasWidth: 1600, canvasHeight: 1000 });
  await signIn(page, ada);
  await page.goto(`/canvas/${id}?e2e=1`);
  await expect(page.getByTestId("workspace")).toHaveAttribute("data-status", "ready", {
    timeout: 45_000,
  });
  const menu = page.getByTestId("brush-menu").filter({ visible: true });
  await menu.click();
  const families = page.locator("[data-family]");
  await expect(families).toHaveCount(6);
  // Pointing at a family opens its brushes to the side.
  await page.getByRole("menuitem", { name: /^Pencils/ }).hover();
  const sub = page.getByRole("menu").filter({ hasText: "Sketching and shading" });
  await expect(sub).toBeVisible();
  await expect(sub.getByRole("menuitem")).toHaveCount(6);
  if (process.env.SHOTS) await page.screenshot({ path: `${SHOTS}/brush-menu.png` });
  await sub.getByRole("menuitem", { name: /^Charcoal/ }).click();
  await expect(menu).toContainText("Charcoal");
  await expect(page.getByRole("menu")).toHaveCount(0);

  // Each family's brushes draw a stroke (one undo step each).
  // Canvas coordinates → screen (the artboard element fills the window, under the bars).
  const at = (x: number, y: number) =>
    page.evaluate(
      ([cx, cy]) =>
        (
          window as unknown as {
            __dtStudio: { toClient(x: number, y: number): { x: number; y: number } };
          }
        ).__dtStudio.toClient(cx, cy),
      [x, y],
    );
  let y = 60;
  let strokes = 0;
  const closed = async () => {
    await expect(page.getByRole("menu")).toHaveCount(0);
    // The menu lets go of the page (pointer events) a moment after it's gone.
    await expect(page.locator("body")).not.toHaveCSS("pointer-events", "none");
  };
  for (const family of ["Pencils", "Pens & ink", "Markers", "Paint", "Airbrush"]) {
    const famRe = new RegExp(`^${family.replace("&", "\\&")}`);
    await menu.click();
    await page.getByRole("menuitem", { name: famRe }).click();
    const list = page.getByRole("menu").last();
    await expect(list.getByRole("menuitem").first()).toBeVisible();
    const names = (await list.getByRole("menuitem").allInnerTexts()).map((n) => n.split("\n")[0]);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await closed();
    for (const name of names) {
      await menu.click();
      await page.getByRole("menuitem", { name: famRe }).click();
      await page
        .getByRole("menu")
        .last()
        .getByRole("menuitem")
        .filter({ has: page.getByText(name, { exact: true }) })
        .click();
      await closed();
      await expect(menu).toContainText(name);
      const from = await at(120, y);
      const to = await at(900, y);
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      for (let i = 1; i <= 12; i++)
        await page.mouse.move(from.x + ((to.x - from.x) * i) / 12, from.y + (i % 2) * 4);
      await page.mouse.up();
      strokes++;
      await expect
        .poll(
          () =>
            page.evaluate(() =>
              (window as unknown as { __dtStudio: { opCount(): number } }).__dtStudio.opCount(),
            ),
          { message: `${name} drew` },
        )
        .toBe(strokes);
      y += 42;
    }
  }
  expect(strokes).toBeGreaterThanOrEqual(20);
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as unknown as { __dtStudio: { opCount(): number } }).__dtStudio.opCount(),
      ),
    )
    .toBe(strokes);
});

test("the banner badge takes turns with other cheerful lines", async ({
  page,
  makeUser,
  signIn,
}) => {
  await signIn(page, await makeUser("Ada"));
  await page.goto("/canvas");
  const badge = page.getByTestId("banner-badge");
  await expect(badge).toHaveText("Ready, set, draw!");
  await expect(badge).not.toHaveText("Ready, set, draw!", { timeout: 6_000 });
  if (process.env.SHOTS)
    await page.screenshot({
      path: `${SHOTS}/badge.png`,
      clip: { x: 0, y: 0, width: 1280, height: 400 },
    });
  await expect(badge).toHaveText("Blank page, big ideas", { timeout: 2_000 });
});

/**
 * The brush bar holds the longest brush names with every value at its widest (500 px,
 * 100%, smoothing 100%) without anything overlapping or spilling out, phone to desktop.
 */
test("brush bar: long names and widest values never overlap", async ({
  page,
  makeUser,
  signIn,
  seedProject,
}) => {
  test.setTimeout(120_000);
  const ada = await makeUser("Ada");
  const id = await seedProject(ada, { name: "Bar", canvasWidth: 1600, canvasHeight: 1000 });
  await signIn(page, ada);
  await page.goto(`/canvas/${id}?e2e=1`);
  await expect(page.getByTestId("workspace")).toHaveAttribute("data-status", "ready", {
    timeout: 45_000,
  });
  // Tablet/desktop: the tool options bar; phones: the brush strip above the dock.
  const bar = page
    .locator('[data-testid="tool-options"], [data-testid="brush-strip"]')
    .filter({ visible: true });
  const menu = page.getByTestId("brush-menu").filter({ visible: true });

  /** Every visible box in the bar: inside the bar, and no two siblings overlapping. */
  const problems = () =>
    bar.evaluate((root) => {
      const out: string[] = [];
      const outer = root.getBoundingClientRect();
      const name = (el: Element) =>
        `${el.tagName.toLowerCase()}[${(el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 24)}]`;
      const visible = (el: Element) => {
        const r = el.getBoundingClientRect();
        const s = getComputedStyle(el);
        return (
          r.width > 0 &&
          r.height > 0 &&
          s.visibility !== "hidden" &&
          // Screen-reader-only text.
          !(s.position === "absolute" && r.width <= 1 && r.height <= 1) &&
          // Decorations laid behind on purpose (a switch's sliding thumb).
          !(s.position === "absolute" && el.getAttribute("aria-hidden") === "true")
        );
      };
      const walk = (parent: Element) => {
        const kids = [...parent.children].filter(visible);
        const box = parent.getBoundingClientRect();
        const clips = getComputedStyle(parent).overflowX !== "visible";
        for (const k of kids) {
          const r = k.getBoundingClientRect();
          if (r.left < outer.left - 0.5 || r.right > outer.right + 0.5)
            out.push(`${name(k)} spills out of the bar`);
          else if (!clips && (r.left < box.left - 0.5 || r.right > box.right + 0.5))
            out.push(`${name(k)} spills out of ${name(parent)}`);
          // Text that doesn't fit and isn't deliberately truncated.
          const s = getComputedStyle(k);
          if (k.tagName === "INPUT" && r.width < 60)
            out.push(`${name(k)} slider squeezed to ${Math.round(r.width)} px`);
          const line = parseFloat(s.lineHeight) || parseFloat(s.fontSize) * 1.3;
          if (k.children.length === 0 && k.textContent?.trim() && r.height > line * 1.5)
            out.push(`${name(k)} wraps onto two lines`);
          if (
            k.scrollWidth > k.clientWidth + 1 &&
            s.textOverflow !== "ellipsis" &&
            k.children.length === 0
          )
            out.push(`${name(k)} text overflows (${k.scrollWidth} > ${k.clientWidth})`);
        }
        for (let i = 0; i < kids.length; i++)
          for (let j = i + 1; j < kids.length; j++) {
            const a = kids[i].getBoundingClientRect();
            const b = kids[j].getBoundingClientRect();
            const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
            const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
            if (w > 0.5 && h > 0.5) out.push(`${name(kids[i])} overlaps ${name(kids[j])}`);
          }
        for (const k of kids) walk(k);
      };
      walk(root);
      return out;
    });

  for (const size of [
    { width: 1280, height: 720 },
    { width: 1024, height: 768 },
    { width: 820, height: 1180 },
    { width: 390, height: 844 },
    { width: 360, height: 740 },
  ]) {
    await page.setViewportSize(size);
    for (const [family, brush] of [
      ["Paint", "Watercolour wash"],
      ["Pencils", "Mechanical pencil"],
      // The eraser's bar is the busiest: it adds the All/This layer switch.
      ["Erasers", "Soft eraser"],
    ]) {
      await menu.click();
      await page.getByRole("menuitem", { name: new RegExp(`^${family}`) }).click();
      await page
        .getByRole("menu")
        .last()
        .getByRole("menuitem")
        .filter({ has: page.getByText(brush, { exact: true }) })
        .click();
      await expect(page.getByRole("menu")).toHaveCount(0);
      await expect(menu).toHaveAccessibleName(`Brush: ${brush}`);
      // Widest values: 500 px, 100 %, smoothing 100 %.
      await bar.getByRole("slider", { name: /^Size/ }).fill(String(Math.sqrt(500)));
      const smoothing = page.getByTestId("smoothing-button").filter({ visible: true });
      if (await smoothing.count()) {
        await bar.getByRole("slider", { name: /^Opacity/ }).fill("1");
        await smoothing.click();
        await page
          .getByRole("dialog")
          .getByRole("slider", { name: /^Smoothing/ })
          .fill("1");
        await page.keyboard.press("Escape");
        await expect(page.getByRole("dialog")).toHaveCount(0);
        await expect(smoothing).toContainText("100%");
      }
      if (process.env.SHOTS)
        await bar.screenshot({ path: `${SHOTS}/bar-${size.width}-${brush.split(" ")[0]}.png` });
      expect(await problems(), `${size.width}px · ${brush}`).toEqual([]);
      await bar.getByRole("slider", { name: /^Size/ }).fill("10.02"); // 100.4 → 100.5 px, shown "101 px"
      await expect(bar).toContainText("101 px");
      expect(await problems(), `${size.width}px · ${brush} · 100.5 px`).toEqual([]);
    }
  }
});

/**
 * The tool rail: tools with types carry a corner mark. The first click picks the tool (no
 * menu); a click on the tool in use opens its types beside it, the same choices as the bar.
 */
test("tool rail: a click on the tool in use opens its types beside it", async ({
  page,
  makeUser,
  signIn,
  seedProject,
}) => {
  test.setTimeout(90_000);
  const ada = await makeUser("Ada");
  const id = await seedProject(ada, { name: "Rail", canvasWidth: 1600, canvasHeight: 1000 });
  await signIn(page, ada);
  await page.goto(`/canvas/${id}?e2e=1`);
  await expect(page.getByTestId("workspace")).toHaveAttribute("data-status", "ready", {
    timeout: 45_000,
  });
  const rail = page.getByRole("navigation", { name: "Tools" }).first();
  const tool = (name: string) => rail.locator(`[data-tool="${name}"]`);
  const menus = page.getByRole("menu");
  const shut = async () => {
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await expect(menus).toHaveCount(0);
    await expect(page.locator("body")).not.toHaveCSS("pointer-events", "none");
  };
  const bar = page.getByTestId("brush-menu").filter({ visible: true });

  const r = (await rail.boundingBox())!;
  // Eraser: the first click picks it and opens nothing…
  await tool("eraser").click();
  await expect(tool("eraser")).toHaveAttribute("aria-pressed", "true");
  await expect(menus).toHaveCount(0);
  // …the second opens its types to the right of the rail.
  await tool("eraser").click();
  const eraserMenu = page.getByTestId("tool-types-eraser");
  await expect(eraserMenu).toBeVisible();
  expect((await eraserMenu.boundingBox())!.x).toBeGreaterThan(r.x + r.width);
  if (process.env.SHOTS) await page.screenshot({ path: `${SHOTS}/rail-eraser.png` });
  await eraserMenu.getByRole("menuitem", { name: /^Soft eraser/ }).click();
  await expect(bar).toHaveAccessibleName("Brush: Soft eraser");
  await expect(page.locator("body")).not.toHaveCSS("pointer-events", "none");
  await tool("eraser").click();
  await page.getByRole("menuitemradio", { name: "All layers" }).click();
  await expect(
    page
      .getByTestId("erase-reach")
      .filter({ visible: true })
      .getByRole("radio", { name: "All layers" }),
  ).toHaveAttribute("aria-checked", "true");
  await expect(menus).toHaveCount(0);

  // Brush: the families, each opening its brushes beside it, as in the bar.
  await tool("brush").click();
  await expect(menus).toHaveCount(0);
  await tool("brush").click();
  const brushMenu = page.getByTestId("tool-types-brush");
  await expect(brushMenu.locator("[data-family]")).toHaveCount(5);
  await brushMenu.getByRole("menuitem", { name: /^Pens & ink/ }).hover();
  const pens = menus.filter({ hasText: "Clean lines and lettering" });
  await expect(pens.getByRole("menuitem")).toHaveCount(5);
  if (process.env.SHOTS) await page.screenshot({ path: `${SHOTS}/rail-brush.png` });
  await pens.getByRole("menuitem", { name: /^Brush pen/ }).click();
  await expect(bar).toHaveAccessibleName("Brush: Brush pen");
  await expect(menus).toHaveCount(0);

  // Select: where it picks from.
  await tool("select").click();
  await tool("select").click();
  await page.getByRole("menuitemradio", { name: "This layer" }).click();
  await expect(
    page.getByTestId("select-scope").getByRole("radio", { name: "This layer" }),
  ).toHaveAttribute("aria-checked", "true");

  // Paint bucket: the fill style.
  await tool("fill").click();
  await tool("fill").click();
  await page.getByRole("menuitemradio", { name: /Gradient/ }).click();
  await expect(page.getByRole("radio", { name: /Gradient/ }).first()).toHaveAttribute(
    "aria-checked",
    "true",
  );

  // Tools without types never open a menu; the keyboard opens the tool in use's types.
  await tool("hand").click();
  await tool("hand").click();
  await expect(menus).toHaveCount(0);
  await tool("brush").click();
  await tool("brush").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("tool-types-brush")).toBeVisible();
  await shut();

  // Phones: the same, opening above the dock.
  await page.setViewportSize({ width: 390, height: 844 });
  const dock = page.getByRole("navigation", { name: "Tools" }).last();
  const dockTop = (await dock.boundingBox())!.y;
  await dock.locator('[data-tool="eraser"]').click();
  await dock.locator('[data-tool="eraser"]').click();
  const up = page.getByTestId("tool-types-eraser");
  await expect(up).toBeVisible();
  expect((await up.boundingBox())!.y + (await up.boundingBox())!.height).toBeLessThanOrEqual(
    dockTop + 1,
  );
  await shut();
});
