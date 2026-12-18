import { mongo } from "mongoose";
import { createDocStore } from "../../../packages/engine/src/doc/store";
import { lassoFillOp } from "../../../packages/engine/src/render/polygon";
import { expect, test } from "./fixtures";
import type { Page } from "@playwright/test";

const pixels = (page: Page) =>
  page.evaluate(async () =>
    (
      window as unknown as {
        __dtStudio: { artworkPixels(): Promise<{ w: number; h: number; rgba: string } | null> };
      }
    ).__dtStudio.artworkPixels(),
  );

test("manual checkpoint preserves rendered pixels, original rows, and offline IndexedDB artwork", async ({
  page,
  browser,
  db,
  makeUser,
  seedProject,
  signIn,
}) => {
  const owner = await makeUser("Checkpoint owner");
  const roomId = new mongo.ObjectId();
  const id = await seedProject(owner, { roomId, canvasWidth: 400, canvasHeight: 300 });
  const store = createDocStore();
  store.initialize(
    { width: 400, height: 300, background: { color: 0xffffff, transparent: false }, createdAt: 0 },
    { name: "Layer 1", createdBy: String(owner.id) },
  );
  store.transact("local", (tx) => {
    tx.addOp(
      store.layerIds()[0],
      lassoFillOp([20, 20, 220, 20, 220, 180, 20, 180], 0x3366ff, String(owner.id))!,
    );
    for (let i = 0; i < 12; i++) {
      const layer = tx.addLayer({ name: `Deleted ${i}`, createdBy: String(owner.id) });
      tx.addOp(layer, lassoFillOp([10, 10, 100, 10, 100, 100], 0xff3366, String(owner.id))!);
      tx.deleteLayer(layer);
    }
  });
  const original = Buffer.from(store.encodeDiff());
  const row = await db.collection("canvasupdates").insertOne({
    projectId: id,
    roomId,
    by: owner.id,
    update: original,
    opIds: [],
    compacted: true,
    createdAt: new Date(),
  });
  store.destroy();
  store.doc.destroy();
  await signIn(page, owner);
  await page.goto(`/canvas/${id}?e2e=1`);
  await expect(page.getByTestId("workspace")).toHaveAttribute("data-status", "ready");
  await page.evaluate(async () => {
    await (
      window as unknown as { __dtStudio: { whenIdle(): Promise<void>; opCount(): number } }
    ).__dtStudio.whenIdle();
  });
  const before = await pixels(page);
  expect(before).toMatchObject({ w: 400, h: 300 });
  const origin = new URL(page.url()).origin;
  const onlineContext = await browser.newContext({
    baseURL: origin,
    viewport: page.viewportSize() ?? { width: 1280, height: 720 },
  });
  await onlineContext.addCookies(await page.context().cookies());
  try {
    // Keep this original tab genuinely offline with one local drawing not on the server.
    await page.context().setOffline(true);
    const box = (await page.getByTestId("artboard").boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.45, box.y + box.height * 0.5);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.55, { steps: 12 });
    await page.mouse.up();
    await expect
      .poll(() =>
        page.evaluate(() =>
          (
            window as unknown as { __dtStudio: { whenIdle(): Promise<void>; opCount(): number } }
          ).__dtStudio.opCount(),
        ),
      )
      .toBeGreaterThan(1);
    const local = await page.evaluate(async (projectId) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open(`dt-doc:${projectId}`);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      try {
        return await new Promise<number[][]>((resolve, reject) => {
          const tx = db.transaction("updates", "readonly"),
            request = tx.objectStore("updates").getAll();
          tx.oncomplete = () => resolve(request.result.map((value: Uint8Array) => [...value]));
          tx.onabort = () => reject(tx.error);
        });
      } finally {
        db.close();
      }
    }, String(id));
    const online = await onlineContext.newPage();
    await online.goto(`/canvas/${id}?e2e=1`);
    await expect(online.getByTestId("workspace")).toHaveAttribute("data-status", "ready");
    await online.getByRole("button", { name: "Canvas history", exact: true }).click();
    await online.getByRole("button", { name: "Preview checkpoint", exact: true }).click();
    await online.getByRole("checkbox").check();
    await Promise.all([
      online.waitForEvent("load"),
      online.getByRole("button", { name: "Confirm new generation", exact: true }).click(),
    ]);
    await expect
      .poll(async () => (await db.collection("projects").findOne({ _id: id }))?.canvasEpoch)
      .toBe(1);
    await expect(online.getByTestId("workspace")).toHaveAttribute("data-status", "ready");
    await online.evaluate(async () => {
      await (
        window as unknown as { __dtStudio: { whenIdle(): Promise<void>; opCount(): number } }
      ).__dtStudio.whenIdle();
    });
    const after = await pixels(online);
    expect(after).toMatchObject({ w: 400, h: 300 });
    // Exact native-resolution RGBA, excluding DOM overlays/PNG encoding. A boolean failure
    // avoids spending minutes pretty-printing an enormous binary diff. No pixel tolerance.
    expect(
      Buffer.from(after!.rgba, "base64").equals(Buffer.from(before!.rgba, "base64")),
      "Exact native artwork RGBA",
    ).toBe(true);
    const stored = await db.collection("canvasupdates").findOne({ _id: row.insertedId });
    expect(stored!.update.buffer).toEqual(original);
    const legacy = await onlineContext.request.post(`/api/projects/${id}/updates`, {
      headers: { "Content-Type": "application/octet-stream", Origin: origin },
      data: original,
    });
    expect(legacy.status()).toBe(409);
    expect((await legacy.json()).error.code).toBe("CANVAS_EPOCH_CHANGED");
    const legacyPull = await onlineContext.request.post(`/api/projects/${id}/sync`, {
      headers: { "Content-Type": "application/octet-stream", Origin: origin },
      data: Buffer.alloc(0),
    });
    expect(legacyPull.status()).toBe(409);
    await page.context().setOffline(false);
    // Reload selects the new namespace; the previous provider/data must remain available.
    await page.reload();
    await expect(page.getByTestId("workspace")).toHaveAttribute("data-status", "ready");
    await page.getByRole("button", { name: "Canvas history", exact: true }).click();
    const download = page.waitForEvent("download");
    await page
      .getByRole("button", { name: "Download this device’s old recovery", exact: true })
      .click();
    const file = await download;
    const { readFile } = await import("node:fs/promises");
    const exported = JSON.parse(await readFile((await file.path())!, "utf8"));
    expect(exported.epoch).toBe(0);
    expect(exported.rows.map((value: string) => [...Buffer.from(value, "base64")])).toEqual(local);
    expect(await db.collection("canvasupdates").countDocuments({ projectId: id, epoch: 1 })).toBe(
      1,
    );
  } finally {
    await page.context().setOffline(false);
    await onlineContext.close();
  }
});
