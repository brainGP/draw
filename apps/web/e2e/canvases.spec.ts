import { expect, test } from "./fixtures";

test.describe("canvases page workflows", () => {
  test("signed-out visitors are sent to sign-in", async ({ page }) => {
    await page.goto("/canvas");
    await expect(page).toHaveURL(/\/login\?callbackUrl=%2Fcanvas/);
    await expect(page.getByRole("button", { name: "Continue with Google" })).toBeVisible();
  });

  test("create a canvas from the dialog, open the workspace, and see it on the canvases page", async ({
    page,
    makeUser,
    signIn,
  }) => {
    const ada = await makeUser("Ada Lovelace");
    await signIn(page, ada);
    await page.goto("/canvas");

    await expect(page.getByRole("heading", { name: "Welcome back, Ada" })).toBeVisible();
    await expect(page.getByText("Start your first canvas")).toBeVisible();
    await expect(page.getByTestId("quota-summary")).toHaveText("0 of 100 canvases used");

    await page.getByRole("button", { name: "New canvas" }).first().click();
    const dialog = page.getByRole("dialog", { name: "New canvas" });
    await expect(dialog).toBeVisible();

    await dialog.getByLabel("Name").fill("Moonlit harbor");
    await dialog.getByRole("tab", { name: "Portrait" }).click();
    await dialog.getByRole("button", { name: /Phone \/ story/ }).click();
    await expect(dialog.getByLabel("Width (px)")).toHaveValue("1080");
    await expect(dialog.getByLabel("Height (px)")).toHaveValue("1920");
    await dialog.getByRole("radio", { name: "#f4efe6" }).click();

    // Validation: an oversized custom size disables Create with a clear message.
    await dialog.getByLabel("Width (px)").fill("9000");
    await expect(dialog.getByText("At most 8192 px")).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Create canvas" })).toBeDisabled();
    await dialog.getByLabel("Width (px)").fill("1080");

    await dialog.getByRole("button", { name: "Create canvas" }).click();

    await expect(page).toHaveURL(/\/canvas\/[a-f0-9]{24}$/);
    await expect(page.getByTestId("workspace-title")).toHaveText("Moonlit harbor");
    await expect(page.getByTestId("workspace")).toHaveAttribute("data-status", "ready", {
      timeout: 30_000,
    });
    await expect(page.getByText("Owner", { exact: true })).toBeVisible();
    // The canvas background is the chosen colour: sample it with the eyedropper.
    await page.getByRole("button", { name: "Eyedropper (I)" }).first().click();
    const box = (await page.getByTestId("artboard").boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect(
      page.getByRole("button", { name: "Current colour #f4efe6" }).first(),
    ).toBeVisible();

    await page.getByRole("link", { name: "Back to your canvases" }).click();
    const card = page.getByTestId("project-card").filter({ hasText: "Moonlit harbor" });
    await expect(card).toBeVisible();
    await expect(card.getByText("1080 × 1920")).toBeVisible();
    // The workspace generated a thumbnail and uploaded it to GridFS; the card shows it.
    await expect(card.locator("img")).toHaveAttribute(
      "src",
      /\/api\/projects\/[a-f0-9]{24}\/thumbnail\?v=/,
    );
    await expect
      .poll(() => card.locator("img").evaluate((img: HTMLImageElement) => img.naturalWidth))
      .toBeGreaterThan(0);
    await expect(page.getByTestId("quota-summary")).toHaveText("1 of 100 canvases used");
  });

  test("rename, duplicate, search, sort and list view", async ({
    page,
    makeUser,
    signIn,
    seedProject,
  }) => {
    const ada = await makeUser("Ada");
    await seedProject(ada, { name: "Banana study" });
    await seedProject(ada, { name: "apple sketch" });
    await seedProject(ada, { name: "Cherry blossom" });
    await signIn(page, ada);
    await page.goto("/canvas");

    const cards = page.getByTestId("project-card");
    await expect(cards).toHaveCount(3);

    // Rename
    await page.getByRole("button", { name: "Actions for Banana study" }).click();
    await page.getByRole("menuitem", { name: "Rename" }).click();
    const rename = page.getByRole("dialog", { name: "Rename canvas" });
    await rename.getByLabel("Name").fill("Banana final");
    await rename.getByRole("button", { name: "Save" }).click();
    await expect(cards.filter({ hasText: "Banana final" })).toBeVisible();
    await expect(page.getByText("Renamed", { exact: true })).toBeVisible();

    // Duplicate
    await page.getByRole("button", { name: "Actions for Cherry blossom" }).click();
    await page.getByRole("menuitem", { name: "Duplicate" }).click();
    await expect(cards.filter({ hasText: "Cherry blossom (copy)" })).toBeVisible();
    await expect(cards).toHaveCount(4);

    // Search (case-insensitive, debounced)
    await page.getByRole("searchbox", { name: "Search canvases" }).fill("CHERRY");
    await expect(cards).toHaveCount(2);
    await page.getByRole("searchbox", { name: "Search canvases" }).fill("zzz");
    await expect(page.getByText('No canvases match "zzz"')).toBeVisible();
    await page.getByRole("button", { name: "Clear search" }).click();
    await expect(cards).toHaveCount(4);

    // Sort by name (case-insensitive)
    await page.getByTestId("canvases-sort").click();
    await page.getByRole("menuitemradio", { name: "Name" }).click();
    await expect(cards.locator("h3")).toHaveText([
      "apple sketch",
      "Banana final",
      "Cherry blossom",
      "Cherry blossom (copy)",
    ]);

    // List view, persisted across reloads
    await page.getByRole("button", { name: "List view" }).click();
    await expect(page.getByTestId("project-row")).toHaveCount(4);
    await page.reload();
    await expect(page.getByTestId("project-row")).toHaveCount(4);
    await expect(page.getByTestId("canvases-sort")).toHaveAccessibleName(/Sort by: Name/);
    await page.getByRole("button", { name: "Grid view" }).click();
    await expect(cards).toHaveCount(4);
  });

  test("delete with confirmation, undo, restore from Recently deleted, delete forever", async ({
    page,
    makeUser,
    signIn,
    seedProject,
    db,
  }) => {
    const ada = await makeUser("Ada");
    const id = await seedProject(ada, { name: "Old draft" });
    await seedProject(ada, { name: "Keeper" });
    await signIn(page, ada);
    await page.goto("/canvas");
    const cards = page.getByTestId("project-card");

    // Cancel does nothing.
    await page.getByRole("button", { name: "Actions for Old draft" }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await page
      .getByRole("dialog", { name: "Delete canvas?" })
      .getByRole("button", { name: "Cancel" })
      .click();
    await expect(cards).toHaveCount(2);

    // Delete, then Undo from the toast.
    await page.getByRole("button", { name: "Actions for Old draft" }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await page
      .getByRole("dialog", { name: "Delete canvas?" })
      .getByRole("button", { name: "Delete" })
      .click();
    await expect(cards).toHaveCount(1);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(cards.filter({ hasText: "Old draft" })).toBeVisible();

    // Delete again, restore from Recently deleted.
    await page.getByRole("button", { name: "Actions for Old draft" }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await page
      .getByRole("dialog", { name: "Delete canvas?" })
      .getByRole("button", { name: "Delete" })
      .click();
    await expect(cards).toHaveCount(1);
    await page.goto("/canvas?view=trash");
    await expect(page.getByRole("heading", { name: "Recently deleted" })).toBeVisible();
    await page.getByRole("button", { name: "Actions for Old draft" }).click();
    await page.getByRole("menuitem", { name: "Restore" }).click();
    await expect(page.getByText("Nothing here")).toBeVisible();
    await page.goto("/canvas");
    await expect(cards).toHaveCount(2);

    // Delete forever.
    await page.getByRole("button", { name: "Actions for Old draft" }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await page
      .getByRole("dialog", { name: "Delete canvas?" })
      .getByRole("button", { name: "Delete" })
      .click();
    await page.goto("/canvas?view=trash");
    await page.getByRole("button", { name: "Actions for Old draft" }).click();
    await page.getByRole("menuitem", { name: "Delete forever" }).click();
    const purged = page.waitForResponse((response) => {
      const url = new URL(response.url());
      return (
        response.request().method() === "DELETE" &&
        url.pathname === `/api/projects/${id}` &&
        url.searchParams.get("permanent") === "true"
      );
    });
    await page
      .getByRole("dialog", { name: "Delete forever?" })
      .getByRole("button", { name: "Delete forever" })
      .click();
    expect((await purged).status()).toBe(204);
    await expect(page.getByText("Nothing here")).toBeVisible();
    expect(await db.collection("projects").countDocuments({ _id: id })).toBe(0);
  });

  test("the 100-canvas limit is shown and enforced", async ({
    page,
    makeUser,
    signIn,
    seedProject,
  }) => {
    const ada = await makeUser("Ada", { projectCount: 99 });
    await seedProject(ada, { name: "Number 100" });
    await signIn(page, ada);
    await page.goto("/canvas");
    await expect(page.getByTestId("quota-summary")).toHaveText("100 of 100 canvases used");
    await expect(page.getByRole("button", { name: "New canvas" }).first()).toBeDisabled();

    // Even if the UI is bypassed (deep link), the dialog and the API refuse.
    await page.goto("/canvas?new=1");
    const dialog = page.getByRole("dialog", { name: "New canvas" });
    await expect(dialog.getByText(/reached the limit of 100 canvases/)).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Create canvas" })).toBeDisabled();
    const res = await page.request.post("/api/projects", {
      data: { name: "Sneaky", canvasWidth: 100, canvasHeight: 100 },
      headers: { origin: new URL(page.url()).origin },
    });
    expect(res.status()).toBe(409);
    expect((await res.json()).error.code).toBe("PROJECT_LIMIT_REACHED");
  });

  test("at the limit, Recently deleted explains why a restore waits and how long it is kept", async ({
    page,
    makeUser,
    signIn,
    seedProject,
  }) => {
    const ada = await makeUser("Ada", { projectCount: 100 });
    const deletedAt = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    await seedProject(ada, { name: "Old sketch", deletedAt });
    await signIn(page, ada);
    await page.goto("/canvas?view=trash");
    await expect(page.getByRole("heading", { name: "Recently deleted" })).toBeVisible();
    await expect(
      page.getByText(
        "Deleted canvases stay here for at least 30 days, then they are deleted for good. Restoring one needs a free canvas slot, and you're using 100 of 100.",
      ),
    ).toBeVisible();

    await page.getByRole("button", { name: "Actions for Old sketch" }).click();
    await page.getByRole("menuitem", { name: "Restore" }).click();
    // The day is shown in the browser's own format.
    const keptUntil = new Date(deletedAt.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString();
    const day = await page.evaluate(
      (iso) =>
        new Date(iso).toLocaleDateString(undefined, {
          day: "numeric",
          month: "long",
          year: "numeric",
        }),
      keptUntil,
    );
    await expect(
      page.getByText(
        `Restoring needs a free canvas slot, and you're using 100 of 100. Delete 1 canvas first, then restore this one. It stays in Recently deleted until at least ${day}; after that it can be deleted for good.`,
      ),
    ).toBeVisible();
    // Still in the bin, untouched.
    await expect(page.getByRole("button", { name: "Actions for Old sketch" })).toBeVisible();
  });

  test("other users' canvases are not accessible", async ({
    page,
    makeUser,
    signIn,
    seedProject,
  }) => {
    const bob = await makeUser("Bob");
    const secret = await seedProject(bob, { name: "Bob's secret" });
    const ada = await makeUser("Ada");
    await signIn(page, ada);

    await page.goto(`/canvas/${secret}`);
    await expect(page.getByRole("heading", { name: "Canvas not found" })).toBeVisible();
    await page.goto("/canvas");
    await expect(page.getByText("Bob's secret")).toHaveCount(0);
    const res = await page.request.get(`/api/projects/${secret}`);
    expect(res.status()).toBe(404);
  });

  test("shared canvases appear under Shared with me with the right role", async ({
    page,
    makeUser,
    signIn,
    seedProject,
  }) => {
    const ada = await makeUser("Ada");
    const bob = await makeUser("Bob Ross");
    await seedProject(bob, {
      name: "Happy trees",
      collaborators: [{ userId: ada.id, role: "viewer", addedBy: bob.id, addedAt: new Date() }],
    });
    await signIn(page, ada);
    await page.goto("/canvas?view=shared");
    const card = page.getByTestId("project-card").filter({ hasText: "Happy trees" });
    await expect(card.getByRole("img", { name: "View only · shared by Bob Ross" })).toBeVisible();
    await card.getByRole("button", { name: "Actions for Happy trees" }).click();
    await expect(page.getByRole("menuitem", { name: "Rename" })).toHaveCount(0);
    await expect(page.getByRole("menuitem", { name: "Delete" })).toHaveCount(0);
    await expect(page.getByRole("menuitem", { name: "Duplicate" })).toBeVisible();
  });
});
