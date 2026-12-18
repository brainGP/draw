import type { Browser, Page } from "@playwright/test";
import { expect, test, type Seeded } from "./fixtures";

/**
 * Drawing together, with two real people: two browser contexts, each signed in as a
 * different user, against the production build and a real (in-memory) replica set, so the
 * change stream, SSE and sync paths are the ones that ship.
 */
test.describe.configure({ mode: "serial" });
test.skip(({ browserName }) => browserName !== "chromium", "two-person flows run in Chromium");

type Person = { page: Page; user: Seeded; close: () => Promise<void> };

async function person(
  browser: Browser,
  user: Seeded,
  signIn: (page: Page, user: Seeded) => Promise<void>,
): Promise<Person> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  await signIn(page, user);
  return { page, user, close: () => context.close() };
}

/** Zooms the view out a few steps around the left edge (ctrl + wheel, like a trackpad pinch). */
async function zoomOut(page: Page) {
  const vp = page.viewportSize()!;
  await page.mouse.move(110, vp.height / 2);
  await page.keyboard.down("Control");
  for (let i = 0; i < 2; i++) await page.mouse.wheel(0, 60);
  await page.keyboard.up("Control");
}

/** Ada makes a room of `mode` on the canvases page; returns its code. */
async function createRoom(page: Page, mode: "shared" | "side-by-side" | "relay") {
  await page.goto("/canvas");
  await page.getByTestId(`start-${mode}`).click();
  await page.getByRole("button", { name: "Create room" }).click();
  await page.waitForURL(/\/room\/[A-Z0-9]{8}$/);
  await expect(page.getByTestId("waiting-room")).toBeVisible();
  return page.url().split("/room/")[1];
}

async function joinWithCode(page: Page, code: string) {
  await page.goto("/canvas");
  // Typed the way people type it: lower case, with the dash (retried until hydrated).
  const typed = `${code.slice(0, 4)}-${code.slice(4)}`.toLowerCase();
  const field = page.getByLabel("Have a code?");
  await expect(async () => {
    await field.fill(typed);
    await expect(field).toHaveValue(typed.toUpperCase(), { timeout: 500 });
  }).toPass();
  await page.getByRole("button", { name: "Join", exact: true }).click();
  await page.waitForURL(new RegExp(`/room/${code}$`));
}

/** The host starts; the waiting room turns into the canvas once the server has made it. */
async function start(page: Page) {
  await page.getByTestId("start-room").click();
  await expect(page.getByTestId("waiting-room")).toBeHidden({ timeout: 20_000 });
}

async function ready(page: Page) {
  await expect(page.getByTestId("workspace")).toHaveAttribute("data-status", "ready", {
    timeout: 20_000,
  });
}

const opCount = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { __dtStudio: { opCount(): number } }).__dtStudio.opCount(),
  );

/** Presses, drags and (unless `hold`) releases across the middle of the artboard. */
async function scribble(page: Page, opts: { hold?: boolean; dy?: number } = {}) {
  const box = (await page.getByTestId("artboard").boundingBox())!;
  const x0 = box.x + box.width * 0.35;
  const y0 = box.y + box.height * (0.5 + (opts.dy ?? 0));
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  for (let i = 1; i <= 20; i++) await page.mouse.move(x0 + i * 8, y0 + Math.sin(i / 3) * 20);
  if (!opts.hold) await page.mouse.up();
}

/** Whether anything is drawn on the live overlay (others' strokes in progress). */
const overlayHasInk = (page: Page) =>
  page.getByTestId("live-overlay").evaluate((c: HTMLCanvasElement) => {
    const ctx = c.getContext("2d");
    if (!ctx || c.width === 0) return false;
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    for (let i = 3; i < d.length; i += 16) if (d[i] > 0) return true;
    return false;
  });

test("together: a friend joins by code, sees strokes live, and undo stays personal", async ({
  browser,
  makeUser,
  signIn,
}) => {
  const ada = await person(browser, await makeUser("Ada"), signIn);
  const bo = await person(browser, await makeUser("Bo"), signIn);
  try {
    const code = await createRoom(ada.page, "shared");
    await joinWithCode(bo.page, code);
    // Ada's waiting room updates live when Bo arrives.
    await expect(ada.page.getByTestId("participants").getByRole("listitem")).toHaveCount(2);

    await start(ada.page);
    for (const p of [ada, bo]) {
      await p.page.goto(`/room/${code}?e2e=1`);
      await ready(p.page);
      await expect(p.page.getByTestId("room-bar")).toBeVisible();
    }
    await expect(bo.page.getByTestId("room-code")).toContainText(code.slice(0, 4));

    // While Ada is still drawing, Bo already sees the stroke on the live layer.
    await scribble(ada.page, { hold: true });
    await expect.poll(() => overlayHasInk(bo.page), { timeout: 10_000 }).toBe(true);
    await ada.page.mouse.up();
    await expect.poll(() => opCount(bo.page), { timeout: 10_000 }).toBe(1);

    // Bo can't undo Ada's stroke; Bo's own stroke reaches Ada.
    await expect(bo.page.getByRole("button", { name: /^Undo/ })).toBeDisabled();
    await bo.page.keyboard.press("ControlOrMeta+z");
    expect(await opCount(bo.page)).toBe(1);
    await scribble(bo.page, { dy: 0.15 });
    await expect.poll(() => opCount(ada.page), { timeout: 10_000 }).toBe(2);

    // A friend's stroke right over yours is drawn on top of the tiles already built (no
    // replay of everything under it), and the result is exactly a full rebuild's.
    await scribble(bo.page);
    await expect.poll(() => opCount(ada.page), { timeout: 10_000 }).toBe(3);
    type Handle = {
      __dtStudio: {
        stats(): { tilesAppended: number } | null;
        liveVsRebuild(): Promise<{ bad: number }>;
      };
    };
    const appended = await ada.page.evaluate(
      () => (window as unknown as Handle).__dtStudio.stats()?.tilesAppended ?? 0,
    );
    expect(appended).toBeGreaterThan(0);
    const diff = await ada.page.evaluate(() =>
      (window as unknown as Handle).__dtStudio.liveVsRebuild(),
    );
    expect(diff.bad).toBe(0);

    // A reload loads the server copy (and the local one) without duplicating anything.
    await bo.page.reload();
    await ready(bo.page);
    expect(await opCount(bo.page)).toBe(3);
  } finally {
    await ada.close();
    await bo.close();
  }
});

test("together: offline strokes are kept and shared when the connection is back", async ({
  browser,
  makeUser,
  signIn,
}) => {
  const ada = await person(browser, await makeUser("Ada"), signIn);
  const bo = await person(browser, await makeUser("Bo"), signIn);
  try {
    const code = await createRoom(ada.page, "shared");
    await joinWithCode(bo.page, code);
    await start(ada.page);
    for (const p of [ada, bo]) {
      await p.page.goto(`/room/${code}?e2e=1`);
      await ready(p.page);
    }
    await ada.page.context().setOffline(true);
    await scribble(ada.page);
    await expect(ada.page.getByText(/Reconnecting… what you draw is kept here/)).toBeVisible({
      timeout: 10_000,
    });
    expect(await opCount(bo.page)).toBe(0);
    await ada.page.context().setOffline(false);
    await expect.poll(() => opCount(bo.page), { timeout: 40_000 }).toBe(1);
  } finally {
    await ada.close();
    await bo.close();
  }
});

test("side by side: everyone draws on their own canvas and watches the other live", async ({
  browser,
  makeUser,
  signIn,
  db,
}) => {
  const ada = await person(browser, await makeUser("Ada"), signIn);
  const bo = await person(browser, await makeUser("Bo"), signIn);
  try {
    const code = await createRoom(ada.page, "side-by-side");
    await joinWithCode(bo.page, code);
    await start(ada.page);
    for (const p of [ada, bo]) {
      await p.page.goto(`/room/${code}?e2e=1`);
      await ready(p.page);
      // The other canvas sits on the surface right next to yours, live.
      await expect(p.page.getByTestId("surface-tile")).toHaveCount(1);
      await expect(p.page.getByTestId("see-everyone")).toHaveCount(0);
      await expect(p.page.getByTestId("peek-artboard")).toHaveAttribute("data-status", "ready", {
        timeout: 20_000,
      });
    }
    // Canvases carry the owner's username (the name friends see).
    await expect(ada.page.getByTestId("workspace-title")).toContainText("· ada");
    await expect(bo.page.getByTestId("workspace-title")).toContainText("· bo");
    // Nothing is pinned until you choose: the side panel stays away.
    await expect(bo.page.getByTestId("surface-tile")).toHaveAttribute("aria-label", "ada's canvas");
    await expect(bo.page.getByTestId("canvas-peek")).toHaveCount(0);
    // Two WebGL renderers on the page: your canvas and the friend's live preview.
    const contexts = await bo.page.evaluate(() =>
      (window as unknown as { __dtStudio: { glContexts(): number } }).__dtStudio.glContexts(),
    );
    expect(contexts).toBe(2);

    await scribble(ada.page);
    await scribble(bo.page);
    const room = await db.collection("rooms").findOne({ code });
    const [adaCanvas, boCanvas] = room!.participants.map((p: { canvasId: unknown }) => p.canvasId);
    // Each stroke went to its owner's canvas only (plus the server's first state).
    await expect
      .poll(() => db.collection("canvasupdates").countDocuments({ projectId: adaCanvas }))
      .toBe(2);
    await expect
      .poll(() => db.collection("canvasupdates").countDocuments({ projectId: boCanvas }))
      .toBe(2);
    const adaUpdate = await db
      .collection("canvasupdates")
      .findOne({ projectId: adaCanvas, compacted: false });
    expect(String(adaUpdate!.by)).toBe(String(ada.user.id));

    // Afterwards (the room ended, then even expired): one card on the canvases page with
    // both drawings, opening onto Bo's canvas with Ada's beside it, only Bo's to change.
    await db.collection("rooms").updateOne({ code }, { $set: { status: "ended" } });
    for (const gone of [false, true]) {
      if (gone) await db.collection("rooms").deleteOne({ code });
      await bo.page.goto("/canvas");
      const card = bo.page.getByTestId("group-preview");
      await expect(card).toHaveCount(1);
      await expect(card.first()).toContainText("Side by side · 2");
      await bo.page.goto(`/canvas/${String(boCanvas)}?e2e=1`);
      await ready(bo.page);
      await expect(bo.page.getByTestId("surface-tile")).toHaveCount(1);
      await expect(bo.page.getByTestId("surface-tile")).toHaveAttribute(
        "aria-label",
        "ada's canvas",
      );
      await expect(bo.page.getByTestId("peek-artboard")).toHaveAttribute("data-status", "ready", {
        timeout: 20_000,
      });
    }
    const before = await db.collection("canvasupdates").countDocuments({ projectId: adaCanvas });
    await scribble(bo.page);
    await expect
      .poll(() => db.collection("canvasupdates").countDocuments({ projectId: boCanvas }))
      .toBeGreaterThan(2);
    expect(await db.collection("canvasupdates").countDocuments({ projectId: adaCanvas })).toBe(
      before,
    );
  } finally {
    await ada.close();
    await bo.close();
  }
});

test("side by side, after the start: a friend asks, the host admits; pin, unpin and follow", async ({
  browser,
  makeUser,
  signIn,
}) => {
  const ada = await person(browser, await makeUser("Ada"), signIn);
  const bo = await person(browser, await makeUser("Bo"), signIn);
  const cy = await person(browser, await makeUser("Cy"), signIn);
  try {
    const code = await createRoom(ada.page, "side-by-side");
    await joinWithCode(bo.page, code);
    await start(ada.page);
    await ada.page.goto(`/room/${code}?e2e=1`);
    await ready(ada.page);

    // Cy arrives late: the room has started, so Cy asks.
    await cy.page.goto(`/room/${code}`);
    await cy.page.getByRole("button", { name: "Ask to join" }).click();
    await expect(cy.page.getByTestId("join-waiting")).toBeVisible();

    // The host sees who's knocking, and lets them in.
    const knock = ada.page.getByTestId("join-requests");
    await expect(knock).toContainText("cy");
    await expect(knock).toContainText("wants to join");
    await knock.getByRole("button", { name: "Admit" }).click();
    await expect(knock).toBeHidden();

    // Cy goes straight in, with a canvas of their own.
    await expect(cy.page.getByTestId("workspace")).toHaveAttribute("data-status", "ready", {
      timeout: 30_000,
    });
    await expect(cy.page.getByTestId("workspace-title")).toContainText("cy");

    // Everyone's canvas is on Cy's surface, next to Cy's own: Cy first, then Ada and Bo in one
    // row (up to 4 a row). Nothing is pinned yet, so there's no side panel.
    const surface = cy.page.getByTestId("surface");
    await expect(surface.getByTestId("surface-you")).toContainText("You");
    await expect(surface.getByTestId("surface-tile")).toHaveCount(2);
    await expect(cy.page.getByTestId("canvas-peek")).toHaveCount(0);
    await zoomOut(cy.page);
    const xs = await surface
      .locator("[data-testid=surface-you], [data-testid=surface-tile]")
      .evaluateAll((els) => els.map((e) => e.getBoundingClientRect()));
    expect(new Set(xs.map((b) => Math.round(b.top))).size).toBe(1); // one row
    expect(xs[0].left).toBeLessThan(xs[1].left);
    expect(xs[1].left).toBeLessThan(xs[2].left);
    await expect(surface.getByTestId("peek-artboard")).toHaveCount(2);

    // One control per person, the eye: watching shows them big at the side and follows their
    // pen. Watch Bo, then Ada (both at the side); stop watching Ada, then Bo: the panel goes.
    const peek = cy.page.getByTestId("canvas-peek");
    await expect(surface.getByRole("button", { name: /^Pin / })).toHaveCount(0);
    await surface.getByRole("button", { name: "Watch Bo live" }).click();
    await expect(peek.getByTestId("pinned-canvas")).toHaveAttribute("aria-label", "bo's canvas");
    await surface.getByRole("button", { name: "Watch Ada live" }).click();
    await expect(peek.getByTestId("pinned-canvas")).toHaveCount(2);
    // Watched canvases float: drag one by its header and it follows the pointer.
    const adaWin = peek.getByTestId("pinned-canvas").filter({ hasText: "Ada" });
    const before = (await adaWin.boundingBox())!;
    const grip = (await adaWin.getByTestId("watch-drag").boundingBox())!;
    const from = { x: grip.x + 40, y: grip.y + grip.height / 2 };
    await cy.page.mouse.move(from.x, from.y);
    await cy.page.mouse.down();
    await cy.page.mouse.move(from.x - 200, from.y + 60, { steps: 12 });
    await expect(adaWin).toHaveAttribute("data-dragging", "true");
    await cy.page.mouse.move(from.x - 400, from.y + 140, { steps: 12 });
    await cy.page.mouse.up();
    await expect(adaWin).not.toHaveAttribute("data-dragging", "true");
    const after = (await adaWin.boundingBox())!;
    expect(after.x).toBeLessThan(before.x - 300);
    expect(after.y).toBeGreaterThan(before.y + 100);
    await adaWin.getByRole("button", { name: "Close Ada's canvas" }).click();
    await expect(peek.getByTestId("pinned-canvas")).toHaveCount(1);
    await expect(peek.getByTestId("pinned-canvas")).toHaveAttribute("aria-label", "bo's canvas");
    // The card at the side is just a name and a close button (no pin, no status words).
    const boCard = peek.getByTestId("pinned-canvas");
    await expect(boCard.getByTestId("watch-live")).toHaveCount(0);
    await expect(boCard).not.toContainText(/Watching|Following|Pin/);
    await boCard.getByRole("button", { name: "Close Bo's canvas" }).click();
    await expect(peek).toHaveCount(0);

    // Watch Ada again: she's at the side and her pen is followed.
    await surface.getByRole("button", { name: "Watch Ada live" }).click();
    const adaPinned = peek.getByTestId("pinned-canvas").filter({ hasText: "Ada" });
    // Watching follows her pen straight away; dragging the view pauses it for a moment.
    const adaView = adaPinned.getByTestId("peek-artboard");
    await expect(adaView).toHaveAttribute("data-following", "true");
    await scribble(ada.page, { hold: true });
    await ada.page.mouse.up();
    await expect(surface.getByRole("button", { name: "Stop watching Ada" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await adaPinned.getByRole("button", { name: "Close Ada's canvas" }).click();
    await expect(peek).toHaveCount(0);
  } finally {
    await ada.close();
    await bo.close();
    await cy.close();
  }
});

test("relay: canvases swap at the host's signal, then the gallery shows them all", async ({
  browser,
  makeUser,
  signIn,
  db,
}) => {
  const ada = await person(browser, await makeUser("Ada"), signIn);
  const bo = await person(browser, await makeUser("Bo"), signIn);
  try {
    const code = await createRoom(ada.page, "relay");
    await joinWithCode(bo.page, code);
    await expect(ada.page.getByTestId("start-room")).toBeEnabled();
    // One round (the default) is a full lap: your own canvas, then your friend's: 2 turns.
    await expect(ada.page.getByRole("textbox", { name: "Rounds" })).toHaveValue("1");
    await expect(ada.page.getByTestId("relay-plan")).toContainText("2 turns");
    await start(ada.page);
    for (const p of [ada, bo]) {
      await p.page.goto(`/room/${code}?e2e=1`);
      await ready(p.page);
      await expect(p.page.getByTestId("relay-clock")).toBeVisible();
      // Just the countdown and the turn: "4:59 · Turn 1/2".
      await expect(p.page.getByTestId("relay-clock")).toHaveText(/^\d+:\d\d\s?· Turn 1\/2$/);
    }
    await expect(ada.page.getByTestId("workspace-title")).toContainText("· ada");
    await scribble(ada.page);
    await expect.poll(() => opCount(ada.page)).toBe(1);

    // The host moves everyone on: "Time's up", then each person is on the other's canvas.
    await ada.page.getByRole("button", { name: "Room controls" }).click();
    await ada.page.getByRole("menuitem", { name: /Next turn now/ }).click();
    const swap = bo.page.getByTestId("swap-overlay");
    await expect(swap).toBeVisible({ timeout: 10_000 });
    // The swap plays out: Bo's own canvas leaves, Ada's swings in.
    await expect(swap.getByTestId("swap-from")).toContainText("Your canvas");
    await bo.page.waitForTimeout(500);
    await bo.page.waitForTimeout(1100);
    await expect(swap.getByTestId("swap-to")).toContainText("ada's canvas");
    await expect(swap).toContainText("Your turn!", { timeout: 5_000 });
    await expect(ada.page.getByTestId("workspace-title")).toContainText("· bo", {
      timeout: 15_000,
    });
    await expect(bo.page.getByTestId("workspace-title")).toContainText("· ada", {
      timeout: 15_000,
    });
    await ready(bo.page);
    await expect(bo.page.getByTestId("swap-overlay")).toBeHidden();
    // Bo continues Ada's drawing: her stroke is there.
    await expect.poll(() => opCount(bo.page), { timeout: 10_000 }).toBe(1);
    await scribble(bo.page, { dy: 0.1 });
    await expect.poll(() => opCount(bo.page)).toBe(2);

    // Last round: the host finishes it and both see the gallery.
    await ada.page.getByRole("button", { name: "Room controls" }).click();
    await ada.page.getByRole("menuitem", { name: "Finish the last turn" }).click();
    for (const p of [ada, bo]) {
      await expect(p.page.getByTestId("room-gallery")).toBeVisible({ timeout: 15_000 });
      await expect(p.page.getByText("That's a wrap!")).toBeVisible();
    }
    // The results: a carousel, one canvas at a time, plus every canvas as a card below.
    const results = ada.page.getByTestId("results-carousel");
    await expect(results.getByTestId("results-page")).toHaveText("1 / 2");
    await expect(results).toContainText("Your canvas");
    await expect(results).toContainText("Drawn by ada → bo");
    // How it was made: Ada's start alone, then with Bo's part added.
    const slide = results.getByTestId("results-slide").first().getByTestId("peek-artboard");
    await expect(slide).toHaveAttribute("data-status", "ready", { timeout: 20_000 });
    const steps = results.getByTestId("made-steps");
    await expect(steps.getByRole("button", { name: /You started it/ })).toBeVisible();
    await expect(steps.getByRole("button", { name: /Bo added/i })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await ada.page.waitForTimeout(400);
    const all = await slide.screenshot();
    await steps.getByRole("button", { name: /You started it/ }).click();
    await expect
      .poll(async () => Buffer.compare(await slide.screenshot(), all) !== 0, { timeout: 5_000 })
      .toBe(true);
    await steps.getByRole("button", { name: /Bo added/i }).click();
    // Play it back: the replay plays over the picture, every line as it was drawn, then the
    // picture shows again.
    await steps.getByTestId("made-play").click();
    await expect(steps.getByTestId("made-play")).toHaveText("Stop");
    await expect(results.getByTestId("replay").getByTestId("timelapse-making")).toBeVisible();
    await expect(results.getByTestId("replay-video")).toBeVisible({ timeout: 60_000 });
    await expect(steps.getByTestId("made-play")).toHaveText("Play it back", { timeout: 30_000 });
    await expect(results.getByTestId("replay")).toHaveCount(0);
    await results.getByRole("button", { name: "Next canvas" }).click();
    await expect(results.getByTestId("results-page")).toHaveText("2 / 2");
    await expect(results).toContainText("bo's canvas");
    await ada.page.waitForTimeout(1500);
    await expect(results.getByRole("button", { name: "Next canvas" })).toBeDisabled();
    await results.focus();
    await ada.page.keyboard.press("ArrowLeft");
    await expect(results.getByTestId("results-page")).toHaveText("1 / 2");
    await results.getByRole("button", { name: "Show Bo's canvas" }).click();
    await expect(results.getByTestId("results-page")).toHaveText("2 / 2");
    await expect(ada.page.getByTestId("gallery-card")).toHaveCount(2);
    await ada.page.getByRole("button", { name: "Show your canvas big" }).click();
    await expect(results.getByTestId("results-page")).toHaveText("1 / 2");
    await expect(ada.page.getByRole("link", { name: "Keep drawing" })).toBeVisible();
    // One title under the picture (switching canvases leaves no stale ones behind).
    await expect(results.getByText("Drawn by", { exact: false })).toHaveCount(1);

    // Timelapse: the canvas drawn again, stroke by stroke, as a video to watch and save.
    if (process.env.SHOTS)
      await results.screenshot({ path: `${process.env.SHOTS}/timelapse-carousel.png` });
    await results.getByTestId("timelapse-open").click();
    const lapse = ada.page.getByTestId("timelapse");
    // Made once on this page (by Play it back): it's there at once.
    const video = lapse.getByTestId("timelapse-video");
    await expect(video).toBeVisible({ timeout: 60_000 });
    // Full HD in the canvas's shape (a square canvas makes a square video).
    await expect(lapse).toContainText(/\d+ s · (1920×1080|1080×1080|1080×1920) · MP4/);
    const [, w, h] = (await lapse.textContent())!.match(/(\d+)×(\d+)/)!;
    const facts = await videoFacts(ada.page);
    expect(facts.width).toBe(Number(w));
    expect(facts.height).toBe(Number(h));
    // Its length follows how long they drew, never slower than it was drawn: two quick
    // strokes here, so the shortest video (2 s of drawing, half a second of blank paper,
    // 2.5 s on the finished picture), not stretched out with empty pauses.
    expect(facts.duration).toBeGreaterThan(4.9);
    expect(facts.duration).toBeLessThan(7);
    // Blank paper first, then the lines grow along their paths as they were drawn (many small
    // steps, never whole strokes popping in), and the end holds the whole drawing.
    const ink = facts.ink;
    const full = ink[ink.length - 1];
    expect(ink[0]).toBeLessThan(50);
    expect(full).toBeGreaterThan(1000);
    for (let i = 1; i < ink.length; i++) expect(ink[i]).toBeGreaterThanOrEqual(ink[i - 1] - 40);
    const steps2 = ink.filter((v, i) => i > 0 && v > ink[i - 1] + 20).length;
    expect(steps2).toBeGreaterThanOrEqual(6);
    // A frame with a stroke half drawn.
    expect(ink.some((v) => v > full * 0.1 && v < full * 0.4)).toBe(true);
    if (process.env.SHOTS)
      await ada.page.screenshot({ path: `${process.env.SHOTS}/timelapse-dialog.png` });
    // Free keeps playback; saving/share controls require the viewer's Pro plan.
    await expect(lapse.getByTestId("timelapse-save")).toHaveCount(0);
    await expect(lapse.getByTestId("timelapse-upgrade")).toBeVisible();
    // The vertical shape is for saving and sharing, so Free doesn't get the choice.
    await expect(lapse.getByTestId("timelapse-format")).toHaveCount(0);
    await db
      .collection("users")
      .updateOne(
        { _id: ada.user.id },
        { $set: { billing: { plan: "pro_monthly", proUntil: new Date(Date.now() + 86_400_000) } } },
      );
    await ada.page.keyboard.press("Escape");
    // A new page requests fresh entitlements after the upgrade.
    await ada.page.reload();
    await ada.page.getByTestId("results-carousel").getByTestId("timelapse-open").click();
    await expect(lapse.getByTestId("timelapse-save")).toBeVisible();
    await expect(video).toBeVisible({ timeout: 60_000 });
    const [download] = await Promise.all([
      ada.page.waitForEvent("download"),
      lapse.getByTestId("timelapse-save").click(),
    ]);
    expect(download.suggestedFilename()).toBe("your-canvas-timelapse.mp4");
    const path = await download.path();
    if (process.env.SHOTS) await download.saveAs(`${process.env.SHOTS}/timelapse.mp4`);
    const { statSync } = await import("node:fs");
    expect(statSync(path).size).toBeGreaterThan(20_000);
    // Pro can also make it vertical (9:16) for Reels, TikTok and Shorts, unless the canvas's
    // own shape is tall already.
    if (Number(h) <= Number(w)) {
      await lapse.getByRole("radio", { name: "Vertical 9:16" }).click();
      await expect(lapse).toContainText(/\d+ s · 1080×1920 · MP4/, { timeout: 60_000 });
      const [tall] = await Promise.all([
        ada.page.waitForEvent("download"),
        lapse.getByTestId("timelapse-save").click(),
      ]);
      expect(tall.suggestedFilename()).toBe("your-canvas-timelapse-vertical.mp4");
    }
    await ada.page.keyboard.press("Escape");

    // A browser without WebCodecs records the same frames instead (WebM, in real time).
    const old = await ada.page.context().newPage();
    await old.addInitScript(() => {
      delete (window as { VideoEncoder?: unknown }).VideoEncoder;
    });
    await old.goto(`/room/${code}`);
    await old.getByTestId("results-carousel").getByTestId("timelapse-open").click();
    await expect(old.getByTestId("timelapse-video")).toBeVisible({ timeout: 60_000 });
    await expect(old.getByTestId("timelapse")).toContainText(/\d+ s · \d+×\d+ · (WEBM|MP4)/);
    await old.close();
  } finally {
    await ada.close();
    await bo.close();
  }
});

/**
 * The timelapse video in the dialog: its size and length, and how much ink is in the
 * picture area on every frame.
 */
async function videoFacts(page: Page) {
  return page.getByTestId("timelapse-video").evaluate(async (el) => {
    const v = el as HTMLVideoElement;
    v.pause();
    if (v.readyState < 1)
      await new Promise((r) => v.addEventListener("loadedmetadata", r, { once: true }));
    const c = document.createElement("canvas");
    c.width = v.videoWidth;
    c.height = v.videoHeight;
    const ctx = c.getContext("2d", { willReadFrequently: true })!;
    const inkAt = async (t: number) => {
      await new Promise((r) => {
        v.addEventListener("seeked", r, { once: true });
        v.currentTime = t;
      });
      ctx.drawImage(v, 0, 0);
      // The picture area: the middle of the frame (the caption is below it).
      const d = ctx.getImageData(
        c.width * 0.1,
        c.height * 0.08,
        c.width * 0.8,
        c.height * 0.7,
      ).data;
      let n = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] < 300) n++;
      return n;
    };
    const ink: number[] = [];
    for (let t = 0.05; t < v.duration; t += 1 / 30) ink.push(await inkAt(t));
    return { width: v.videoWidth, height: v.videoHeight, duration: v.duration, ink };
  });
}

test("joining: wrong codes are explained, and links open a join screen", async ({
  browser,
  makeUser,
  signIn,
}) => {
  const ada = await person(browser, await makeUser("Ada"), signIn);
  const bo = await person(browser, await makeUser("Bo"), signIn);
  try {
    await bo.page.goto("/canvas");
    const join = bo.page.getByRole("button", { name: "Join", exact: true });
    // The box keeps 8 letters/digits at most and adds the dash itself; Join waits for all 8.
    await expect(async () => {
      await bo.page.getByLabel("Have a code?").fill("hello");
      await expect(bo.page.getByLabel("Have a code?")).toHaveValue("HELL-O", { timeout: 500 });
    }).toPass();
    await expect(join).toBeDisabled();
    await bo.page.getByLabel("Have a code?").fill("hello1234xyz");
    await expect(bo.page.getByLabel("Have a code?")).toHaveValue("HELL-O123");
    await join.click();
    await expect(bo.page.getByText(/Codes are 8 letters and numbers/)).toBeVisible();
    await bo.page.getByLabel("Have a code?").fill("AAAA-AAAA");
    await bo.page.getByRole("button", { name: "Join", exact: true }).click();
    await expect(bo.page.getByText(/No room has that code/)).toBeVisible();

    const code = await createRoom(ada.page, "relay");
    await bo.page.goto(`/room/${code}`);
    await expect(bo.page.getByRole("heading", { name: /relay game/i })).toBeVisible();
    await bo.page.getByRole("button", { name: "Join the room" }).click();
    await expect(bo.page.getByTestId("waiting-room")).toBeVisible();
    await expect(ada.page.getByTestId("participants").getByRole("listitem")).toHaveCount(2);
  } finally {
    await ada.close();
    await bo.close();
  }
});

test("coming back to the canvases page after joining or starting a room shows it fresh", async ({
  browser,
  makeUser,
  signIn,
}) => {
  // Next keeps the canvases page mounted but hidden while you're in a room (cacheComponents
  // uses <Activity>). Coming back must not show the old code still "joining", or the
  // "Start a room" dialog still open.
  const ada = await person(browser, await makeUser("Ada"), signIn);
  const bo = await person(browser, await makeUser("Bo"), signIn);
  try {
    const code = await createRoom(ada.page, "shared");
    await joinWithCode(bo.page, code);
    await expect(bo.page.getByTestId("waiting-room")).toBeVisible();
    // In-app links (client-side navigation), the way people leave a room.
    await bo.page.getByRole("link", { name: "Your canvases" }).click();
    await bo.page.waitForURL(/\/canvas$/);
    await expect(bo.page.getByLabel("Have a code?")).toHaveValue("");
    await expect(bo.page.getByRole("button", { name: "Join", exact: true })).toBeDisabled();
    await expect(bo.page.getByTestId("my-rooms").getByTestId("room-card")).toHaveCount(1);

    await ada.page.getByRole("link", { name: "Your canvases" }).click();
    await ada.page.waitForURL(/\/canvas$/);
    await expect(ada.page.getByTestId("my-rooms")).toBeVisible();
    await expect(ada.page.getByRole("dialog", { name: "Start a room" })).toHaveCount(0);
    // And it still works the second time round.
    await ada.page.getByTestId("start-relay").click();
    await expect(ada.page.getByRole("button", { name: "Create room" })).toBeEnabled();
  } finally {
    await ada.close();
    await bo.close();
  }
});

test("waiting room settings: taps and typing change at once, Start waits for the save", async ({
  browser,
  makeUser,
  signIn,
}) => {
  const ada = await person(browser, await makeUser("Ada"), signIn);
  const bo = await person(browser, await makeUser("Bo"), signIn);
  try {
    await ada.page.goto("/canvas");
    await ada.page.getByTestId("start-impostor").click();
    await ada.page.getByRole("button", { name: "Create room" }).click();
    await ada.page.waitForURL(/\/room\/[A-Z0-9]{8}$/);
    const code = ada.page.url().split("/room/")[1];
    await joinWithCode(bo.page, code);
    const page = ada.page;
    const strokes = page.getByRole("textbox", { name: "Strokes per turn" });
    const time = page.getByRole("textbox", { name: "Time per turn" });
    const startBtn = page.getByTestId("start-room");
    await expect(strokes).toHaveValue("2");

    // Four quick taps: the number follows each tap straight away, past the old limit of 3.
    const more = page.getByRole("button", { name: "More: Strokes per turn" });
    for (let i = 0; i < 4; i++) await more.click();
    await expect(strokes).toHaveValue("6", { timeout: 500 });
    // Start says it's saving until the room has the new value, then is ready again.
    await expect(startBtn).toContainText("Saving");
    await expect(startBtn).toContainText("Start the game");
    await expect(bo.page.getByText("Strokes per turn").locator("..")).toContainText("6");

    // Typed: minutes:seconds, kept within the limit (2 min a turn).
    await time.click();
    await time.fill("1:30");
    await time.press("Enter");
    await expect(time).toHaveValue("1 min 30 s");
    await time.click();
    await time.fill("10");
    await time.press("Enter");
    await expect(time).toHaveValue("2 min");
    await strokes.click();
    await strokes.fill("15");
    await strokes.press("Enter");
    await expect(strokes).toHaveValue("15");
    await expect(startBtn).toContainText("Start the game");
    await expect(bo.page.getByText("Time per turn").locator("..")).toContainText("2 min");
    await expect(bo.page.getByText("Strokes per turn").locator("..")).toContainText("15");
    // And they survive a reload (they were saved, not just shown).
    await page.reload();
    await expect(page.getByRole("textbox", { name: "Strokes per turn" })).toHaveValue("15");
  } finally {
    await ada.close();
    await bo.close();
  }
});

test("your rooms: right-click or ⋯ to rename, close or leave", async ({
  browser,
  makeUser,
  signIn,
}) => {
  const ada = await person(browser, await makeUser("Ada"), signIn);
  const bob = await person(browser, await makeUser("Bob"), signIn);
  try {
    const code = await createRoom(ada.page, "shared");
    await joinWithCode(bob.page, code);

    // The host: right-click the card for Open, Copy code, Rename and Close room.
    await ada.page.goto("/canvas");
    const card = ada.page.getByTestId("room-card");
    await expect(card).toHaveCount(1);
    await card.click({ button: "right" });
    const menu = ada.page.getByRole("menu");
    await expect(menu.getByRole("menuitem")).toHaveText([
      "Open",
      "Copy code",
      "Rename",
      "Close room",
    ]);
    await menu.getByRole("menuitem", { name: "Rename" }).click();
    const name = ada.page.getByRole("dialog").getByLabel("Name");
    await name.fill("Sketch club");
    await ada.page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
    await expect(card).toContainText("Sketch club");

    // A guest can only leave (before the start), from the ⋯ button too.
    await bob.page.goto("/canvas");
    const bobCard = bob.page.getByTestId("room-card");
    await expect(bobCard).toContainText("Sketch club");
    await bob.page.getByRole("button", { name: "Actions for Sketch club" }).click();
    await expect(bob.page.getByRole("menu").getByRole("menuitem")).toHaveText([
      "Open",
      "Copy code",
      "Leave room",
    ]);
    await bob.page.getByRole("menuitem", { name: "Leave room" }).click();
    await bob.page.getByRole("dialog").getByRole("button", { name: "Leave room" }).click();
    await expect(bobCard).toHaveCount(0);

    // The host closes it: it leaves "Your rooms".
    await card.click({ button: "right" });
    await ada.page.getByRole("menuitem", { name: "Close room" }).click();
    await ada.page.getByRole("dialog").getByRole("button", { name: "Close room" }).click();
    await expect(card).toHaveCount(0);
  } finally {
    await ada.close();
    await bob.close();
  }
});

test("passcode: the host turns it on; the right digits let you in, otherwise you ask quietly", async ({
  browser,
  makeUser,
  signIn,
}) => {
  const ada = await person(browser, await makeUser("Ada"), signIn);
  const bo = await person(browser, await makeUser("Bo"), signIn);
  const cy = await person(browser, await makeUser("Cy"), signIn);
  const dee = await person(browser, await makeUser("Dee"), signIn);
  try {
    const code = await createRoom(ada.page, "shared");
    // The host turns the passcode on: four digits appear, and they can set their own.
    const control = ada.page.getByTestId("passcode-control");
    await control.getByTestId("passcode-switch").click();
    const digits = control.getByTestId("passcode-digits");
    // On at once with 0000, selected for typing over; New code picks four random digits.
    await expect(digits).toHaveValue("0000");
    await expect(digits).toBeFocused();
    await control.getByTestId("passcode-new").click();
    await expect(digits).not.toHaveValue("0000");
    await expect(digits).toHaveValue(/^\d{4}$/);
    await digits.fill("4821");
    await expect(control).toContainText("Friends enter these 4 digits");
    // Saved (nothing left on its way): still there after a reload.
    await expect(control).toHaveAttribute("data-saving", "false");
    await expect(async () => {
      await ada.page.reload();
      await expect(ada.page.getByTestId("passcode-digits")).toHaveValue("4821", { timeout: 2000 });
    }).toPass({ timeout: 15_000 });

    // Bo, with the code: the passcode screen. A wrong passcode is explained; the right one joins.
    await joinWithCode(bo.page, code);
    const pass = bo.page.getByLabel("Enter the room's passcode");
    await expect(pass).toBeVisible();
    if (process.env.SHOTS) await bo.page.screenshot({ path: `${process.env.SHOTS}/pass-join.png` });
    await pass.fill("1111");
    await expect(bo.page.locator("#join-error")).toContainText("4 tries left");
    await pass.fill("4821");
    await expect(bo.page.getByTestId("waiting-room")).toBeVisible();
    await expect(bo.page.getByText("This room has a passcode.")).toBeVisible();
    await expect(ada.page.getByTestId("participants").getByRole("listitem")).toHaveCount(2);

    // Cy has no passcode and asks: the host sees Cy listed (no pop-up) and admits.
    await cy.page.goto(`/room/${code}`);
    await cy.page.getByRole("button", { name: /^Ask .* to let you in$/ }).click();
    await expect(cy.page.getByTestId("join-waiting")).toBeVisible();
    const asking = ada.page.getByTestId("asking-list");
    await expect(asking).toContainText("cy");
    if (process.env.SHOTS)
      await ada.page.screenshot({ path: `${process.env.SHOTS}/pass-waiting.png`, fullPage: true });
    await expect(ada.page.getByTestId("join-requests")).toHaveCount(0);
    await asking.getByRole("button", { name: /^Admit/ }).click();
    await expect(cy.page.getByTestId("waiting-room")).toBeVisible({ timeout: 15_000 });
    await expect(ada.page.getByTestId("participants").getByRole("listitem")).toHaveCount(3);

    // After the start: the lock in the room bar shows the passcode and who's quietly asking.
    await start(ada.page);
    await ada.page.goto(`/room/${code}?e2e=1`);
    await ready(ada.page);
    const lock = ada.page.getByTestId("room-lock");
    await expect(lock).toContainText("4821");
    await dee.page.goto(`/room/${code}`);
    await dee.page.getByRole("button", { name: /^Ask .* to let you in$/ }).click();
    await expect(lock).toHaveAccessibleName("Passcode on, 1 asking to join");
    await expect(ada.page.getByTestId("join-requests")).toHaveCount(0); // no pop-up
    await lock.click();
    if (process.env.SHOTS) await ada.page.screenshot({ path: `${process.env.SHOTS}/pass-bar.png` });
    await ada.page
      .getByTestId("asking-list")
      .getByRole("button", { name: /^Admit/ })
      .click();
    await expect(dee.page.getByTestId("workspace")).toHaveAttribute("data-status", "ready", {
      timeout: 30_000,
    });

    // Turned off from the room bar: the lock opens.
    await ada.page.getByTestId("passcode-switch").click();
    await expect(lock).toHaveAccessibleName("Passcode off");
  } finally {
    await Promise.all([ada, bo, cy, dee].map((p) => p.close()));
  }
});
