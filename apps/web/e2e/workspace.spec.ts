import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

/**
 * M5/M6 workspace workflows through the real UI (mouse input, the production build, an
 * isolated in-memory database). Drawing results are checked with the app's own eyedropper,
 * which samples the composited canvas.
 */

async function openCanvas(page: Page, url: string) {
  await page.goto(url);
  await expect(page.getByTestId("workspace")).toHaveAttribute("data-status", "ready", {
    timeout: 45_000,
  });
}

/** Canvas-space helper: the artboard is fitted on open, so use fractions of its box. */
async function canvasBox(page: Page) {
  return (await page.getByTestId("artboard").boundingBox())!;
}

async function drawLine(page: Page, from: [number, number], to: [number, number], steps = 24) {
  await page.mouse.move(from[0], from[1]);
  await page.mouse.down();
  for (let i = 1; i <= steps; i++) {
    await page.mouse.move(
      from[0] + ((to[0] - from[0]) * i) / steps,
      from[1] + ((to[1] - from[1]) * i) / steps,
    );
  }
  await page.mouse.up();
}

/** Picks the colour at a point with the eyedropper; returns the hex shown on the rail. */
async function sample(page: Page, x: number, y: number) {
  await page.keyboard.press("i");
  await page.mouse.click(x, y);
  const dot = page.getByRole("button", { name: /^Current colour #/ }).first();
  const label = (await dot.getAttribute("aria-label"))!;
  return label.replace("Current colour ", "");
}

async function setHex(page: Page, value: string) {
  const input = page.getByLabel("Hex").first();
  await input.fill(value);
  await input.blur();
}

test.describe("workspace (desktop)", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("draw → add layer → reorder → hide → undo, then reload restores the artwork from this device", async ({
    page,
    makeUser,
    signIn,
    seedProject,
  }) => {
    const ada = await makeUser("Ada");
    const id = await seedProject(ada, {
      name: "Studio test",
      canvasWidth: 800,
      canvasHeight: 600,
      backgroundColor: "#ffffff",
    });
    await signIn(page, ada);
    await openCanvas(page, `/canvas/${id}`);
    await expect(page.getByTestId("save-status")).toHaveAttribute("data-state", "saved", {
      timeout: 15_000,
    });

    const b = await canvasBox(page);
    // The fitted artboard sits centered; draw well inside it.
    const cx = b.x + b.width / 2;
    const cy = b.y + b.height / 2;

    // Ink pen, big and opaque, in a known colour.
    await page.getByTestId("brush-menu").filter({ visible: true }).click();
    await page.getByRole("menuitem", { name: /^Pens & ink/ }).click();
    await page.getByRole("menuitem", { name: /^Ink pen/ }).click();
    await setHex(page, "#ff7040");
    const size = page.getByRole("slider", { name: /Size/ });
    await size.fill(String(Math.sqrt(60)));
    await drawLine(page, [cx - 150, cy], [cx + 150, cy]);
    expect(await sample(page, cx, cy)).toBe("#ff7040");

    // New layer above, paint a different colour across the first stroke.
    await page.getByRole("button", { name: "Add layer" }).click();
    await expect(page.getByTestId("layer-row")).toHaveCount(2);
    await expect(page.getByTestId("layer-row").first()).toHaveAttribute("data-selected", "true");
    await page.keyboard.press("b");
    await setHex(page, "#59acff");
    await drawLine(page, [cx, cy - 120], [cx, cy + 120]);
    expect(await sample(page, cx, cy)).toBe("#59acff");

    // Move the new layer below Layer 1: the orange stroke is on top at the crossing.
    await page.getByRole("button", { name: "Move Layer 2 down" }).click();
    await expect(page.getByTestId("layer-row").first()).toContainText("Layer 1");
    expect(await sample(page, cx, cy)).toBe("#ff7040");

    // Hide Layer 1: the blue stroke shows again.
    await page.getByRole("button", { name: "Hide Layer 1" }).click();
    expect(await sample(page, cx, cy)).toBe("#59acff");
    // Drawing on a hidden layer is refused, with an explanation.
    await page.getByRole("button", { name: "Layer 1", exact: true }).click();
    await page.keyboard.press("b");
    await expect(page.getByText(/This layer is hidden/)).toBeVisible();

    // Undo the hide (⌘/Ctrl+Z): orange on top again.
    await page.keyboard.press("ControlOrMeta+z");
    await expect(page.getByRole("button", { name: "Hide Layer 1" })).toBeVisible();
    expect(await sample(page, cx, cy)).toBe("#ff7040");

    // Eraser over the crossing on Layer 1 reveals the blue below.
    await page.keyboard.press("e");
    await page.getByRole("slider", { name: /Size/ }).fill(String(Math.sqrt(80)));
    await drawLine(page, [cx - 20, cy], [cx + 20, cy], 8);
    expect(await sample(page, cx, cy)).toBe("#59acff");

    // Everything is saved locally; reload restores it from IndexedDB.
    await expect(page.getByTestId("save-status")).toHaveAttribute("data-state", "saved", {
      timeout: 15_000,
    });
    await page.reload();
    await openCanvas(page, `/canvas/${id}`);
    await expect(page.getByTestId("layer-row")).toHaveCount(2);
    const b2 = await canvasBox(page);
    expect(await sample(page, b2.x + b2.width / 2, b2.y + b2.height / 2)).toBe("#59acff");
    expect(await sample(page, b2.x + b2.width / 2 - 120, b2.y + b2.height / 2)).toBe("#ff7040");
  });

  test("recovery-required canvases remain read-only without initializing or posting a replacement", async ({
    page,
    makeUser,
    signIn,
    seedProject,
  }) => {
    const ada = await makeUser("Ada");
    const id = await seedProject(ada, { name: "Recovery", drawingStartedAt: new Date() });
    await signIn(page, ada);
    let posts = 0;
    page.on("request", (req) => {
      if (req.method() === "POST" && req.url().endsWith(`/api/projects/${id}/updates`)) posts++;
    });
    await page.route(`**/api/projects/${id}/sync`, (route) =>
      route.fulfill({
        status: 409,
        contentType: "application/json",
        body: JSON.stringify({
          error: {
            code: "CANVAS_RECOVERY_REQUIRED",
            message: "This canvas needs recovery and is read-only. Its saved artwork is unchanged.",
          },
        }),
      }),
    );
    await page.goto(`/canvas/${id}`);
    await expect(page.getByTestId("workspace")).toHaveAttribute("data-status", "error");
    await expect(
      page.getByRole("alert").filter({ hasText: "This canvas needs recovery and is read-only." }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Brush (B)", exact: true })).toBeDisabled();
    await page.reload();
    await expect(page.getByTestId("workspace")).toHaveAttribute("data-status", "error");
    expect(posts).toBe(0);
  });

  test("a rejected save preserves real IndexedDB artwork across recovery and reload", async ({
    page,
    db,
    makeUser,
    signIn,
    seedProject,
  }) => {
    const ada = await makeUser("Ada");
    const id = await seedProject(ada, {
      name: "Local recovery",
      canvasWidth: 800,
      canvasHeight: 600,
    });
    await signIn(page, ada);
    await openCanvas(page, `/canvas/${id}?e2e=1`);
    await expect.poll(() => db.collection("canvasdocs").countDocuments({ _id: id })).toBe(1);
    let posts = 0;
    const refusal = {
      error: {
        code: "CANVAS_RECOVERY_REQUIRED",
        message: "This canvas needs recovery and is read-only.",
      },
    };
    await page.route(`**/api/projects/${id}/updates`, (route) => {
      posts++;
      return route.fulfill({
        status: 409,
        contentType: "application/json",
        body: JSON.stringify(refusal),
      });
    });
    const count = () =>
      page.evaluate(() =>
        (window as unknown as { __dtStudio: { opCount(): number } }).__dtStudio.opCount(),
      );
    const b = await canvasBox(page);
    await drawLine(
      page,
      [b.x + b.width * 0.3, b.y + b.height * 0.5],
      [b.x + b.width * 0.7, b.y + b.height * 0.5],
    );
    await expect.poll(count).toBe(1);
    await expect(page.getByRole("button", { name: "Brush (B)", exact: true })).toBeDisabled();
    await expect(page.getByTestId("save-status")).toHaveAttribute("data-state", "saved");
    const unsent = () =>
      page.evaluate((projectId) => localStorage.getItem(`dt-unsent:${projectId}`), id.toString());
    expect(await unsent()).toBe("1");
    const stroke = () =>
      page.evaluate(() =>
        (window as unknown as { __dtStudio: { lastStroke(): unknown } }).__dtStudio.lastStroke(),
      );
    const beforeReload = await stroke();
    expect(beforeReload).not.toBeNull();
    const updates = await page.evaluate(async (projectId) => {
      const request = indexedDB.open(`dt-doc:${projectId}`);
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      try {
        const tx = database.transaction("updates", "readonly");
        const read = tx.objectStore("updates").getAll();
        return await new Promise<number[][]>((resolve, reject) => {
          tx.oncomplete = () => resolve(read.result.map((bytes: Uint8Array) => Array.from(bytes)));
          tx.onabort = () => reject(tx.error);
        });
      } finally {
        database.close();
      }
    }, id.toString());
    expect(updates.length).toBeGreaterThan(0);
    expect(posts).toBe(1);
    await page.route(`**/api/projects/${id}/sync`, (route) =>
      route.fulfill({
        status: 409,
        contentType: "application/json",
        body: JSON.stringify(refusal),
      }),
    );
    await page.reload();
    await expect(page.getByTestId("workspace")).toHaveAttribute("data-status", "error");
    await expect.poll(count).toBe(1);
    expect(await stroke()).toEqual(beforeReload);
    expect(await unsent()).toBe("1");
    await expect(page.getByRole("button", { name: "Brush (B)", exact: true })).toBeDisabled();
    expect(posts).toBe(1); // Neither recovery nor reload submits a blank/replacement state.
  });

  test("the drawing is saved online: a fresh browser opens it, and a duplicate has it too", async ({
    page,
    browser,
    makeUser,
    signIn,
    seedProject,
    db,
  }) => {
    const ada = await makeUser("Ada");
    const id = await seedProject(ada, { name: "Online" });
    await signIn(page, ada);
    await openCanvas(page, `/canvas/${id}`);
    const b = await canvasBox(page);
    await setHex(page, "#3366ff");
    await page.keyboard.press("b");
    for (let i = 0; i < 6; i++) {
      const y = b.y + b.height * (0.3 + i * 0.07);
      await drawLine(page, [b.x + b.width * 0.3, y], [b.x + b.width * 0.7, y]);
    }
    // Saved online ~2 s after the last stroke (nothing left unsent), compressed.
    await expect
      .poll(() => page.evaluate((k) => localStorage.getItem(k), `dt-unsent:${id}`), {
        timeout: 15_000,
      })
      .toBeNull();
    expect((await db.collection("canvasdocs").findOne({}))?.codec).toBe("zstd");

    // Another browser (empty IndexedDB, like a new device) gets it from the server.
    const other = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const p2 = await other.newPage();
    await signIn(p2, ada);
    await openCanvas(p2, `/canvas/${id}`);
    const b2 = await canvasBox(p2);
    expect(await sample(p2, b2.x + b2.width / 2, b2.y + b2.height * 0.44)).toBe("#3366ff");
    await other.close();

    // A duplicate carries the artwork as well.
    await page.goto("/canvas");
    const card = page.getByTestId("project-card").filter({ hasText: "Online" });
    await card.hover();
    await card.getByRole("button", { name: /^Actions for/ }).click();
    await page.getByRole("menuitem", { name: "Duplicate" }).click();
    await page.getByRole("button", { name: "Open" }).click(); // on the "Duplicated" toast
    await page.waitForURL(/\/canvas\/[a-f0-9]{24}/);
    await expect(page.getByTestId("workspace")).toHaveAttribute("data-status", "ready", {
      timeout: 45_000,
    });
    expect(page.url()).not.toContain(String(id));
    const b3 = await canvasBox(page);
    expect(await sample(page, b3.x + b3.width / 2, b3.y + b3.height * 0.44)).toBe("#3366ff");
  });

  test("viewers can look around but every drawing control is disabled", async ({
    page,
    makeUser,
    signIn,
    seedProject,
    db,
  }) => {
    const owner = await makeUser("Olga");
    const vi = await makeUser("Vi");
    const id = await seedProject(owner, { name: "Shared piece" });
    await db.collection("projects").updateOne({ _id: id }, {
      $push: {
        collaborators: { userId: vi.id, role: "viewer", addedBy: owner.id, addedAt: new Date() },
      },
    } as never);
    await signIn(page, vi);
    await openCanvas(page, `/canvas/${id}`);
    await expect(page.getByText("View only", { exact: false }).first()).toBeVisible();
    await expect(page.getByRole("button", { name: "Brush (B)" }).first()).toBeDisabled();
    await expect(page.getByRole("button", { name: "Add layer" })).toBeDisabled();
    await expect(page.getByRole("button", { name: /^Undo/ })).toBeDisabled();
  });
});

test.describe("studio controls (Phase 2)", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("brush ring follows the pointer at brush size × zoom; colours swap; layers duplicate", async ({
    page,
    makeUser,
    signIn,
    seedProject,
  }) => {
    const ada = await makeUser("Ada");
    const id = await seedProject(ada, { name: "Controls", canvasWidth: 800, canvasHeight: 600 });
    await signIn(page, ada);
    await openCanvas(page, `/canvas/${id}`);
    const b = await canvasBox(page);
    const ring = page.getByTestId("brush-cursor");

    // Ring diameter = brush size × zoom, at several zoom levels.
    for (const zoom of ["50%", "100%", "200%"]) {
      await page.getByTestId("zoom-level").click();
      await page.getByRole("menuitem", { name: zoom, exact: true }).click();
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
      await expect(ring).toHaveCSS("opacity", "1");
      const scale = parseInt(zoom) / 100;
      const size = Number(
        (await page.getByRole("slider", { name: /Size/ }).getAttribute("aria-valuetext"))!.replace(
          " px",
          "",
        ),
      );
      const w = await ring.evaluate((el) => el.getBoundingClientRect().width);
      expect(Math.abs(w - size * scale)).toBeLessThan(1.5);
    }
    // ] grows the brush and the ring with it; the system cursor is hidden under the ring.
    const before = await ring.evaluate((el) => el.getBoundingClientRect().width);
    await page.keyboard.press("BracketRight");
    await page.mouse.move(b.x + b.width / 2 + 3, b.y + b.height / 2);
    await expect
      .poll(() => ring.evaluate((el) => el.getBoundingClientRect().width))
      .toBeGreaterThan(before);
    await expect(page.getByTestId("artboard")).toHaveAttribute("data-brush-cursor", "ring");
    // The eraser ring is dashed; the hand tool has no ring.
    await page.keyboard.press("e");
    await page.mouse.move(b.x + b.width / 2 + 6, b.y + b.height / 2);
    await expect(ring).toHaveAttribute("data-kind", "eraser");
    await page.keyboard.press("h");
    await page.mouse.move(b.x + b.width / 2 + 9, b.y + b.height / 2);
    await expect(ring).toHaveCSS("opacity", "0");

    // Primary/secondary: pick a colour, swap with X, swap back with the back disc.
    await page.keyboard.press("b");
    await setHex(page, "#ff8cbc");
    const primary = () =>
      page
        .getByRole("button", { name: /^Current colour #/ })
        .first()
        .getAttribute("aria-label");
    expect(await primary()).toBe("Current colour #ff8cbc");
    await page.mouse.move(b.x + 5, b.y + 5);
    await page.keyboard.press("x");
    expect(await primary()).toBe("Current colour #ffffff");
    await page
      .getByRole("button", { name: /^Secondary colour #ff8cbc/ })
      .first()
      .click();
    expect(await primary()).toBe("Current colour #ff8cbc");

    // The colour square changes the colour by keyboard too.
    const square = page.getByTestId("sv-square").first();
    await square.focus();
    await page.keyboard.press("ArrowDown");
    expect(await primary()).not.toBe("Current colour #ff8cbc");

    // Draw, duplicate the layer from its menu, then undo the duplicate in one step.
    await drawLine(
      page,
      [b.x + b.width * 0.3, b.y + b.height / 2],
      [b.x + b.width * 0.7, b.y + b.height / 2],
    );
    await page.getByRole("button", { name: "More for Layer 1" }).click();
    await page.getByRole("menuitem", { name: "Duplicate" }).click();
    await expect(page.getByTestId("layer-row")).toHaveCount(2);
    await expect(page.getByTestId("layer-row").first()).toContainText("Layer 1 copy");
    await page.keyboard.press("ControlOrMeta+z");
    await expect(page.getByTestId("layer-row")).toHaveCount(1);

    // Blend mode is a dropdown.
    await page.getByTestId("blend-select").click();
    await page.getByRole("option", { name: "Multiply" }).click();
    await expect(page.getByTestId("blend-select")).toContainText("Multiply");
  });
});

test.describe("lasso fill (Phase 3)", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("draw around an area to fill it; undo removes it; locked layers refuse", async ({
    page,
    makeUser,
    signIn,
    seedProject,
  }) => {
    const ada = await makeUser("Ada");
    const id = await seedProject(ada, {
      name: "Lasso",
      canvasWidth: 800,
      canvasHeight: 600,
      backgroundColor: "#ffffff",
    });
    await signIn(page, ada);
    await openCanvas(page, `/canvas/${id}?e2e=1`);
    const b = await canvasBox(page);
    const cx = b.x + b.width / 2;
    const cy = b.y + b.height / 2;
    await setHex(page, "#62d962");
    await page.keyboard.press("l");
    await expect(page.getByTestId("workspace")).toHaveAttribute("data-tool", "lasso");
    await expect(page.getByTestId("tool-options")).toContainText("Draw around an area");

    // Trace a rough circle around the centre and release.
    await page.mouse.move(cx + 120, cy);
    await page.mouse.down();
    for (let i = 1; i <= 48; i++) {
      const a = (i / 48) * Math.PI * 2;
      await page.mouse.move(cx + Math.cos(a) * 120, cy + Math.sin(a) * 90);
    }
    await page.mouse.up();
    expect(await sample(page, cx, cy)).toBe("#62d962");
    expect(await sample(page, cx + 200, cy)).toBe("#ffffff");
    const diff = await page.evaluate(() =>
      (
        window as unknown as { __dtStudio: { liveVsRebuild(): Promise<{ bad: number }> } }
      ).__dtStudio.liveVsRebuild(),
    );
    expect(diff.bad).toBe(0);

    // One undo step removes the whole fill.
    await page.keyboard.press("ControlOrMeta+z");
    expect(await sample(page, cx, cy)).toBe("#ffffff");

    // Redo brings it back; the eraser cuts through it; both survive a reload.
    await page.keyboard.press("ControlOrMeta+Shift+z");
    expect(await sample(page, cx, cy)).toBe("#62d962");
    await page.keyboard.press("e");
    await drawLine(page, [cx - 160, cy], [cx + 160, cy], 12);
    expect(await sample(page, cx, cy)).toBe("#ffffff");
    expect(await sample(page, cx, cy - 60)).toBe("#62d962");
    await expect(page.getByTestId("save-status")).toHaveAttribute("data-state", "saved", {
      timeout: 15_000,
    });
    await page.reload();
    await openCanvas(page, `/canvas/${id}?e2e=1`);
    expect(await sample(page, cx, cy)).toBe("#ffffff");
    expect(await sample(page, cx, cy - 60)).toBe("#62d962");
    expect(await sample(page, cx + 200, cy)).toBe("#ffffff");
    await page.waitForFunction(() => "__dtStudio" in window);
    const afterReload = await page.evaluate(() =>
      (
        window as unknown as { __dtStudio: { liveVsRebuild(): Promise<{ bad: number }> } }
      ).__dtStudio.liveVsRebuild(),
    );
    expect(afterReload.bad).toBe(0);

    // A locked layer refuses the fill and says why.
    await page.getByRole("button", { name: "More for Layer 1" }).click();
    await page.getByRole("menuitem", { name: "Lock" }).click();
    await page.keyboard.press("l");
    await expect(page.getByText(/This layer is locked/)).toBeVisible();
    await page.mouse.move(cx + 60, cy);
    await page.mouse.down();
    for (let i = 1; i <= 16; i++) {
      const a = (i / 16) * Math.PI * 2;
      await page.mouse.move(cx + Math.cos(a) * 60, cy + Math.sin(a) * 60);
    }
    await page.mouse.up();
    expect(await sample(page, cx, cy)).toBe("#ffffff");
  });
});

test.describe("local data (M7)", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  const localDocs = (page: Page) =>
    page.evaluate(async () =>
      (await indexedDB.databases()).map((d) => d.name ?? "").filter((n) => n.startsWith("dt-doc:")),
    );

  test("deleting a canvas forever also deletes its artwork from this device (F9)", async ({
    page,
    makeUser,
    signIn,
    seedProject,
  }) => {
    const ada = await makeUser("Ada");
    const keep = await seedProject(ada, { name: "Keeper" });
    const gone = await seedProject(ada, { name: "Old draft" });
    await signIn(page, ada);
    for (const id of [keep, gone]) {
      await openCanvas(page, `/canvas/${id}`);
      const b = await canvasBox(page);
      await drawLine(
        page,
        [b.x + b.width * 0.3, b.y + b.height / 2],
        [b.x + b.width * 0.7, b.y + b.height / 2],
      );
      await expect(page.getByTestId("save-status")).toHaveAttribute("data-state", "saved", {
        timeout: 15_000,
      });
    }
    await page.goto("/canvas");
    expect((await localDocs(page)).sort()).toEqual([`dt-doc:${keep}`, `dt-doc:${gone}`].sort());

    await page.getByRole("button", { name: "Actions for Old draft" }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await page
      .getByRole("dialog", { name: "Delete canvas?" })
      .getByRole("button", { name: "Delete" })
      .click();
    // Moving to Recently deleted keeps the artwork (it can be restored).
    expect(await localDocs(page)).toContain(`dt-doc:${gone}`);
    await page.goto("/canvas?view=trash");
    await page.getByRole("button", { name: "Actions for Old draft" }).click();
    await page.getByRole("menuitem", { name: "Delete forever" }).click();
    await page
      .getByRole("dialog", { name: "Delete forever?" })
      .getByRole("button", { name: "Delete forever" })
      .click();
    await expect.poll(() => localDocs(page)).toEqual([`dt-doc:${keep}`]);
  });

  test("sign-out asks, and can remove every drawing from this device", async ({
    page,
    makeUser,
    signIn,
    seedProject,
  }) => {
    const ada = await makeUser("Ada");
    const id = await seedProject(ada, { name: "Private sketch" });
    await signIn(page, ada);
    await openCanvas(page, `/canvas/${id}`);
    const b = await canvasBox(page);
    await drawLine(
      page,
      [b.x + b.width * 0.3, b.y + b.height / 2],
      [b.x + b.width * 0.7, b.y + b.height / 2],
    );
    await expect(page.getByTestId("save-status")).toHaveAttribute("data-state", "saved", {
      timeout: 15_000,
    });
    await page.goto("/settings");
    await page.getByRole("button", { name: "Sign out", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Sign out" });
    await expect(dialog).toContainText("1 drawing saved in this browser");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toBeHidden();
    expect(await localDocs(page)).toEqual([`dt-doc:${id}`]);

    await page.getByRole("button", { name: "Sign out", exact: true }).click();
    await dialog
      .getByRole("button", { name: "Sign out and remove the copies on this device" })
      .click();
    await expect(page).toHaveURL(/\/en$/);
    expect(await localDocs(page)).toEqual([]);
    // The session is gone too.
    await page.goto("/canvas");
    await expect(page).toHaveURL(/\/login/);
  });

  test("?perf=1 shows the renderer HUD; without it there is none", async ({
    page,
    makeUser,
    signIn,
    seedProject,
  }) => {
    const ada = await makeUser("Ada");
    const id = await seedProject(ada, { name: "Perf", canvasWidth: 5000, canvasHeight: 5000 });
    await signIn(page, ada);
    await openCanvas(page, `/canvas/${id}`);
    await expect(page.getByText(/^Large canvas:/)).toBeVisible();
    await expect(page.getByTestId("perf-hud")).toHaveCount(0);
    await openCanvas(page, `/canvas/${id}?perf=1`);
    await expect(page.getByTestId("perf-hud")).toContainText("tiles");
  });
});

test.describe("workspace (phone)", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("bottom dock, sheets and drawing fit a phone screen", async ({
    page,
    makeUser,
    signIn,
    seedProject,
  }) => {
    const ada = await makeUser("Ada");
    const id = await seedProject(ada, {
      name: "Pocket sketch",
      canvasWidth: 1080,
      canvasHeight: 1920,
    });
    await signIn(page, ada);
    await openCanvas(page, `/canvas/${id}`);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    const dock = page.getByRole("navigation", { name: "Tools" }).last();
    await expect(dock).toBeInViewport();
    // Four main tools and More, each a full 44 px touch target; the rest wait under More.
    for (const name of [/^Brush/, /^Eraser/, /^Paint bucket/, /^Select/, /^More tools/]) {
      const box = (await dock.getByRole("button", { name }).boundingBox())!;
      expect(box.width).toBeGreaterThanOrEqual(44);
    }
    await expect(dock.getByRole("button", { name: /^Eyedropper/ })).toHaveCount(0);
    await dock.getByRole("button", { name: "More tools" }).click();
    const more = page.getByRole("group", { name: "More tools" });
    await more.getByRole("button", { name: "Move view" }).click();
    await expect(more).toBeHidden();
    // More shows the tool you're holding.
    await expect(dock.getByRole("button", { name: "More tools (Move view)" })).toBeVisible();
    await dock.getByRole("button", { name: /^Brush/ }).click();
    await expect(dock.getByRole("button", { name: "More tools" })).toBeVisible();
    await dock.getByRole("button", { name: "Layers" }).click();
    const sheet = page.getByRole("dialog", { name: "Layers" });
    await expect(sheet.getByTestId("layer-row")).toHaveCount(1);
    await sheet.getByRole("button", { name: "Add layer" }).click();
    await expect(sheet.getByTestId("layer-row")).toHaveCount(2);
    await sheet.getByRole("button", { name: "Close" }).last().click();
    await expect(sheet).toBeHidden();
    // Sheets close with a drag down from the top, like the ones on the canvases page.
    await dock.getByRole("button", { name: "Layers" }).click();
    await expect(sheet).toBeVisible();
    await sheet
      .locator("[data-sheet]")
      .evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    const top = (await sheet.locator("[data-sheet]").boundingBox())!;
    await page.mouse.move(top.x + 40, top.y + 14);
    await page.mouse.down();
    await page.mouse.move(top.x + 40, top.y + 260, { steps: 10 });
    await page.mouse.up();
    await expect(sheet).toBeHidden();
    await expect(sheet.getByTestId("layer-row")).toHaveCount(0);
    const b = await canvasBox(page);
    await drawLine(
      page,
      [b.x + b.width * 0.3, b.y + b.height * 0.5],
      [b.x + b.width * 0.7, b.y + b.height * 0.5],
    );
    await expect(page.getByRole("button", { name: /^Undo/ })).toBeEnabled();
  });
});
