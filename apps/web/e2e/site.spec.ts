import type { Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { expect, test } from "./fixtures";

/** Export, link previews, 404, icons and SEO files, and room canvas recommendations. */

async function drawLine(page: Page, from: [number, number], to: [number, number], steps = 40) {
  await page.mouse.move(from[0], from[1]);
  await page.mouse.down();
  for (let i = 1; i <= steps; i++)
    await page.mouse.move(
      from[0] + ((to[0] - from[0]) * i) / steps,
      from[1] + ((to[1] - from[1]) * i) / steps,
    );
  await page.mouse.up();
}

test.describe("export", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("saves a full-resolution PNG, stitched seamlessly from pieces", async ({
    page,
    makeUser,
    signIn,
    seedProject,
    db,
  }) => {
    test.setTimeout(90_000);
    const ada = await makeUser("Ada");
    await db
      .collection("users")
      .updateOne(
        { _id: ada.id },
        { $set: { billing: { plan: "pro_monthly", proUntil: new Date(Date.now() + 86_400_000) } } },
      );
    // Bigger than the screen's drawing buffer: the export needs several pieces.
    const id = await seedProject(ada, {
      name: "Harbor at dusk",
      canvasWidth: 3000,
      canvasHeight: 2000,
      backgroundColor: "#ffffff",
    });
    await signIn(page, ada);
    await page.goto(`/canvas/${id}`);
    await expect(page.getByTestId("workspace")).toHaveAttribute("data-status", "ready", {
      timeout: 45_000,
    });
    const b = (await page.getByTestId("artboard").boundingBox())!;
    const y = b.y + b.height / 2;
    await drawLine(page, [b.x + b.width * 0.15, y], [b.x + b.width * 0.85, y]);

    await page.getByRole("button", { name: "Export image" }).click();
    const dialog = page.getByTestId("export-dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("radio", { name: /PNG/ })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      dialog.getByTestId("export-download").click(),
    ]);
    expect(download.suggestedFilename()).toBe("Harbor-at-dusk.png");
    await expect(page.getByTestId("export-done")).toContainText("3000×2000 PNG");
    const bytes = readFileSync((await download.path())!);
    // PNG signature, then IHDR width/height (big-endian).
    expect(bytes.subarray(1, 4).toString()).toBe("PNG");
    expect(bytes.readUInt32BE(16)).toBe(3000);
    expect(bytes.readUInt32BE(20)).toBe(2000);

    // Decode it in the page and look at the pixels: the line is continuous across the
    // pieces' seams, and the background is white.
    const probe = await page.evaluate(async (b64) => {
      const blob = await (await fetch(`data:image/png;base64,${b64}`)).blob();
      const bmp = await createImageBitmap(blob);
      const c = new OffscreenCanvas(bmp.width, bmp.height);
      const ctx = c.getContext("2d")!;
      ctx.drawImage(bmp, 0, 0);
      const darkest = (x: number) => {
        const col = ctx.getImageData(x, 960, 1, 80).data;
        let min = 255;
        for (let i = 0; i < col.length; i += 4) min = Math.min(min, col[i]);
        return min;
      };
      const xs = [600, 1000, 1270, 1290, 1500, 2000, 2400];
      const corner = Array.from(ctx.getImageData(10, 10, 1, 1).data);
      return { line: xs.map(darkest), corner };
    }, bytes.toString("base64"));
    for (const v of probe.line) expect(v).toBeLessThan(80);
    expect(probe.corner).toEqual([255, 255, 255, 255]);
  });
});

test.describe("site", () => {
  test("a signed-out invite link shows its code without private room data", async ({ browser }) => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const res = await page.goto("/room/K7MQ2XDP");
    expect(res?.status()).toBe(200);
    await expect(page.getByTestId("invite-sign-in")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Come draw together!" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Continue with Google" })).toBeVisible();
    const og = await page.locator('meta[property="og:image"]').getAttribute("content");
    expect(og).toMatch(/\/og\/invite\?code=K7MQ2XDP$/);
    await expect(page.locator('meta[property="og:title"]')).toHaveAttribute(
      "content",
      "Room K7MQ-2XDP · CanvasTogether",
    );
    await expect(page.getByTestId("invite-code")).toHaveText("K7MQ-2XDP");
    const img = await page.request.get("/og/invite?code=K7MQ2XDP");
    expect(img.status()).toBe(200);
    expect(img.headers()["content-type"]).toBe("image/png");
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
    await ctx.close();
  });

  test("unknown pages get the 404 page", async ({ page }) => {
    const res = await page.goto("/no-such-page-here");
    expect(res?.status()).toBe(404);
    await expect(page.getByRole("heading", { name: "This page wandered off" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Home" })).toBeVisible();
  });

  test("icons, manifest, robots, sitemap and share image", async ({ page, request }) => {
    const icon = await request.get("/icon.svg");
    expect(icon.status()).toBe(200);
    expect(await icon.text()).toContain("<svg");
    expect((await request.get("/apple-icon")).headers()["content-type"]).toBe("image/png");
    expect((await request.get("/manifest.webmanifest")).status()).toBe(200);
    const robots = await (await request.get("/robots.txt")).text();
    // Signed-in pages and invitations stay fetchable so crawlers see their noindex.
    expect(robots).toContain("Disallow: /api/");
    expect(robots).not.toContain("Disallow: /canvas");
    expect(robots).not.toContain("Disallow: /room/");
    expect(robots).toContain("Sitemap:");
    const invite = await request.get("/room/K7MQ2XDP");
    expect(invite.headers()["x-robots-tag"]).toBe("noindex, nofollow");
    const sitemap = await (await request.get("/sitemap.xml")).text();
    expect(sitemap).toContain("<urlset");
    expect(sitemap).toContain("/draw-together");
    expect(sitemap).toContain("/data-deletion");
    const sitemapPaths = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(
      (match) => new URL(match[1]).pathname,
    );
    expect(sitemapPaths.join(" ")).not.toMatch(/\/room\/|\/canvas|\/login/);
    expect((await request.get("/opengraph-image")).headers()["content-type"]).toBe("image/png");

    await page.goto("/");
    await expect(page.locator('link[rel="icon"][href*="icon.svg"]')).toHaveCount(1);
    // Link preview bots get the metadata in <head>, once, with this server's address.
    for (const [path, image] of [
      ["/", "/opengraph-image"],
      ["/room/K7MQ2XDP", "/og/invite?code=K7MQ2XDP"],
    ]) {
      const html = await (
        await request.get(path, { headers: { "user-agent": "facebookexternalhit/1.1" } })
      ).text();
      const head = html.slice(0, html.indexOf("</head>"));
      const tags = head.match(/property="og:image" content="([^"]+)"/g) ?? [];
      expect(tags, path).toHaveLength(1);
      expect(tags[0]).toContain(image);
    }
    expect(await page.locator('script[type="application/ld+json"]').textContent()).toContain(
      "WebApplication",
    );
    await expect(page.getByRole("heading", { name: "Draw together, live" })).toBeVisible();
    await expect(page.getByText("coming next")).toHaveCount(0);
  });

  test("public invitation guide explains joining without listing private room codes", async ({
    page,
  }) => {
    await page.goto("/draw-together");
    await expect(
      page.getByRole("heading", { level: 1, name: "One link. Draw together." }),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: "Start or join a room" })).toHaveAttribute(
      "href",
      "/en/canvas",
    );
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", /\/draw-together$/);
    await expect(page.locator('meta[name="robots"][content*="noindex"]')).toHaveCount(0);
  });

  test("room canvas size follows the mode's recommendation", async ({ page, makeUser, signIn }) => {
    await signIn(page, await makeUser("Ada"));
    await page.goto("/canvas");
    await page.getByTestId("start-relay").click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("button", { name: /Quick sketch/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(dialog.getByTestId("size-hint")).toContainText("short turns");
    await dialog.getByRole("radio", { name: "Together" }).click();
    await expect(dialog.getByRole("button", { name: /Landscape/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    // Picking a size yourself sticks when the mode changes.
    await dialog.getByRole("button", { name: /Portrait/ }).click();
    await dialog.getByRole("radio", { name: "Side by side" }).click();
    await expect(dialog.getByRole("button", { name: /Portrait/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(dialog.getByTestId("size-hint")).toContainText("works best on square");
  });
});

test("in-app browsers (Instagram) are asked to open the page in Safari", async ({ browser }) => {
  const ig = await browser.newContext({
    viewport: { width: 390, height: 780 },
    userAgent:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 357.0.0.25.101 (iPhone15,2; iOS 18_1; en_US; en; scale=3.00; 1179x2556; 667466580)",
  });
  const page = await ig.newPage();
  await page.goto("/room/K7MQ2XDP");
  const sheet = page.getByTestId("open-in-browser");
  await expect(sheet).toBeVisible();
  await expect(sheet).toContainText("Open in Safari to draw");
  await sheet.getByRole("button", { name: "Not now" }).click();
  await expect(sheet).toBeHidden();
  await page.reload();
  await expect(page.getByText("Come draw together!")).toBeVisible();
  await expect(sheet).toBeHidden(); // stays dismissed for the visit
  await ig.close();

  const normal = await browser.newPage();
  await normal.goto("/room/K7MQ2XDP");
  await expect(normal.getByText("Come draw together!")).toBeVisible();
  await expect(normal.getByTestId("open-in-browser")).toHaveCount(0);
  await normal.close();
});

test("when the app swallows the hand-off to Safari, the sheet shows the two taps instead", async ({
  browser,
}) => {
  const IG =
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 357.0.0.25.101 (iPhone15,2; iOS 18_1; en_US; en; scale=3.00; 1179x2556; 667466580)";
  const ig = await browser.newContext({ viewport: { width: 390, height: 780 }, userAgent: IG });
  const page = await ig.newPage();
  // The hand-off link exists only on https: serve the test server under an https name.
  const local = new URL(test.info().project.use.baseURL!);
  await page.route("https://draw.test/**", async (route) => {
    const url = route.request().url().replace("https://draw.test", local.origin);
    route.fulfill({ response: await route.fetch({ url }) });
  });
  await page.goto("https://draw.test/en/room/K7MQ2XDP");
  const sheet = page.getByTestId("open-in-browser");
  await expect(sheet).toHaveAttribute("data-mode", "handoff");
  // Like Instagram's browser, this one doesn't know x-safari-https: nothing happens.
  await sheet.getByTestId("open-in-browser-go").click();
  await expect(sheet).toHaveAttribute("data-mode", "steps");
  await expect(sheet.getByRole("status")).toContainText("Instagram didn't let us switch");
  await expect(sheet.getByTestId("open-in-browser-steps")).toContainText("••• at the top right");
  await expect(sheet.getByTestId("open-in-browser-steps")).toContainText(
    "Open in external browser",
  );
  await expect(page).toHaveURL("https://draw.test/en/room/K7MQ2XDP"); // still here, nothing broke
  await ig.close();

  // Older iPhones (before iOS 17) can't be switched automatically: the steps come first.
  const old = await browser.newContext({
    viewport: { width: 390, height: 780 },
    userAgent: IG.replaceAll("18_1", "16_7"),
  });
  const p2 = await old.newPage();
  await p2.goto("/room/K7MQ2XDP");
  await expect(p2.getByTestId("open-in-browser")).toHaveAttribute("data-mode", "steps");
  await expect(p2.getByTestId("open-in-browser-go")).toHaveCount(0);
  await old.close();
});

test("search engines get the drawing keywords, structured data and the FAQ", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveTitle("Draw Online: Free Drawing Canvas · CanvasTogether");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Draw online, together.");
  const description = await page.locator('meta[name="description"]').getAttribute("content");
  expect(description).toMatch(/Draw online/);
  expect(description).toMatch(/canvas/);
  expect(description!.length).toBeLessThanOrEqual(160);

  const ld = JSON.parse(
    (await page.locator('script[type="application/ld+json"]').textContent()) ?? "{}",
  ) as { "@graph": { "@type": string; mainEntity?: { name: string }[] }[] };
  const types = ld["@graph"].map((n) => n["@type"]);
  expect(types).toEqual(["WebSite", "WebApplication", "FAQPage"]);
  const questions = ld["@graph"][2].mainEntity!.map((q) => q.name);

  // The FAQ is on the page too (Google requires it to be visible), and opens on click.
  const faq = page.getByRole("region", { name: "Drawing online, explained" });
  for (const q of questions) await expect(faq.getByText(q, { exact: true })).toBeVisible();
  await faq.getByText(questions[2], { exact: true }).click();
  await expect(faq.getByText(/Start a room and share its 8-character code/)).toBeVisible();
});

test("CanvasTogether header fits 320px and 375px, signed in and signed out", async ({
  page,
  makeUser,
  signIn,
}) => {
  const user = await makeUser("Small Screen Brand");
  for (const signedIn of [false, true]) {
    if (signedIn) await signIn(page, user);
    for (const width of [320, 375]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/");
      const header = page.getByRole("banner");
      await expect(header.getByRole("link", { name: "CanvasTogether", exact: true })).toBeVisible();
      await expect(
        header.getByRole("link", { name: signedIn ? "Your canvases" : "Sign in", exact: true }),
      ).toBeVisible();
      const brand = await header
        .getByRole("link", { name: "CanvasTogether", exact: true })
        .boundingBox();
      const action = await header
        .getByRole("link", { name: signedIn ? "Your canvases" : "Sign in", exact: true })
        .boundingBox();
      expect(action!.x - (brand!.x + brand!.width)).toBeGreaterThanOrEqual(8);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        width,
      );
    }
  }
});
