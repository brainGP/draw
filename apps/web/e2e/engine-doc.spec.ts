import type { Page } from "@playwright/test";
import { ObjectId } from "mongodb";
import { expect, test } from "./fixtures";

/**
 * Phase 3 M1, in real browsers with real IndexedDB (Chromium, Firefox and WebKit projects):
 * the drawing document persists locally and a reload restores it; blobs persist; the save
 * status is honest. Plus the F8 path end to end (local save → server flag → size locked).
 * Correctness only: nothing here measures performance.
 */
type DocState = {
  meta: { width: number; height: number } | null;
  layers: { id: string; name: string; opCount: number }[];
  ops: Record<string, unknown>[][];
  brushes: number;
  canUndo: boolean;
  hasArtwork: boolean;
  audit: { known: number; unknown: number; invalid: unknown[] };
};

async function openHarness(page: Page, query: string) {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`/dev/doc?${query}`);
  await page.waitForFunction(() => window.__DT_DOC__?.ready === true, null, { timeout: 20_000 });
  await expect(page.getByTestId("harness-error")).toHaveCount(0);
  return errors;
}

const call = <T>(page: Page, fn: string, ...args: unknown[]) =>
  page.evaluate(
    ([f, a]) =>
      (window.__DT_DOC__ as unknown as Record<string, (...x: unknown[]) => unknown>)[f as string](
        ...(a as unknown[]),
      ),
    [fn, args] as const,
  ) as Promise<T>;

test("reload restores the document from this device (exit criterion)", async ({ page }) => {
  const doc = `e2e-${Date.now()}`;
  const errors = await openHarness(page, `doc=${doc}`);
  expect(await page.evaluate(() => window.__DT_DOC__!.loadResult)).toBe("empty");

  const ids: string[] = [];
  for (const seed of [11, 12, 13]) ids.push(await call<string>(page, "addStroke", seed));
  await call(page, "addStroke", 14, { pressure: false }); // mouse stroke: no pressure channel
  expect(await call(page, "undo")).toBe(true); // one op = one undo step
  expect(await call<boolean>(page, "flush")).toBe(true);
  await expect(page.getByTestId("save-status")).toHaveText("Saved on this device");
  await expect(page.getByTestId("save-status")).toHaveAttribute("data-status", "saved");
  const before = await call<DocState>(page, "state");
  expect(before.ops[0].map((o) => o.id)).toEqual(ids);

  await page.reload();
  await page.waitForFunction(() => window.__DT_DOC__?.ready === true);
  expect(await page.evaluate(() => window.__DT_DOC__!.loadResult)).toBe("restored");
  const after = await call<DocState>(page, "state");
  expect(after.ops).toEqual(before.ops); // same records, same sample bytes
  expect(after.layers).toEqual(before.layers);
  expect(after.meta).toEqual(before.meta);
  expect(after.brushes).toBe(1); // interned once
  expect(after.canUndo).toBe(false); // the undo stack isn't persisted (documented)
  expect(after.audit).toEqual({ known: 3, unknown: 0, invalid: [] });
  await expect(page.getByTestId("save-status")).toHaveText("Saved on this device");

  // Edits after a reload keep saving, and survive another reload.
  await call(page, "addStroke", 21);
  expect(await call<boolean>(page, "flush")).toBe(true);
  await page.reload();
  await page.waitForFunction(() => window.__DT_DOC__?.ready === true);
  expect((await call<DocState>(page, "state")).ops[0]).toHaveLength(4);
  expect(errors).toEqual([]);
});

test("documents are separate per project, and blobs persist by content hash", async ({ page }) => {
  await openHarness(page, `doc=a-${Date.now()}`);
  await call(page, "addStroke", 1);
  const png = [
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 2,
    0, 0, 0, 2, 8, 6, 0, 0, 0, 1, 2, 3, 4,
  ];
  const hash = await call<string>(page, "putBlob", png);
  expect(hash).toMatch(/^[0-9a-f]{64}$/);
  expect(await call<boolean>(page, "flush")).toBe(true);

  await openHarness(page, `doc=b-${Date.now()}`);
  const other = await call<DocState>(page, "state");
  expect(other.hasArtwork).toBe(false); // another canvas's document is untouched
  expect(await call<number[] | null>(page, "getBlob", hash)).toEqual(png); // blobs are shared by hash
});

test.describe("F8 end to end", () => {
  test("first local save of artwork notifies the server; size and background then lock", async ({
    page,
    makeUser,
    signIn,
    seedProject,
    db,
  }) => {
    const ada = await makeUser("Ada");
    await signIn(page, ada);
    const id = (await seedProject(ada, { canvasWidth: 800, canvasHeight: 600 })).toString();
    await openHarness(page, `project=${id}`);

    // Opening and initializing an empty document is not "drawing".
    expect(await call<boolean>(page, "flush")).toBe(true);
    expect(await call<string>(page, "notifier")).toBe("idle");
    let p = await db.collection("projects").findOne({ _id: new ObjectId(id) });
    expect(p?.drawingStartedAt ?? null).toBeNull();

    await call(page, "addStroke", 5);
    await expect(page.getByTestId("harness-info")).toContainText("Server recorded drawing started");
    expect(await call<string>(page, "notifier")).toBe("done");
    p = await db.collection("projects").findOne({ _id: new ObjectId(id) });
    expect(p?.drawingStartedAt).toBeInstanceOf(Date);
    // Only metadata reached the server: the project has no artwork fields.
    expect(Object.keys(p!).sort()).not.toContain("samples");

    // Still honest: the status speaks about this device only.
    await expect(page.getByTestId("save-status")).toHaveText("Saved on this device");

    const res = await page.request.patch(`/api/projects/${id}`, {
      data: { canvasWidth: 1024, canvasHeight: 768 },
      headers: { origin: new URL(page.url()).origin },
    });
    expect(res.status()).toBe(409);
    expect((await res.json()).error.code).toBe("CANVAS_LOCKED");
  });

  test("a viewer's device never notifies", async ({ page, makeUser, signIn, seedProject, db }) => {
    const ada = await makeUser("Ada");
    const vic = await makeUser("Vic");
    const id = await seedProject(ada, {
      collaborators: [{ userId: vic.id, role: "viewer", addedBy: ada.id, addedAt: new Date() }],
    });
    await signIn(page, vic);
    await openHarness(page, `project=${id}`);
    // Even if a document with artwork existed locally, a viewer doesn't notify.
    await call(page, "addStroke", 9);
    await call(page, "flush");
    expect(await call<string>(page, "notifier")).toBe("idle");
    const p = await db.collection("projects").findOne({ _id: id });
    expect(p?.drawingStartedAt ?? null).toBeNull();
  });
});
