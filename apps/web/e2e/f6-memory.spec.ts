import { writeFileSync } from "node:fs";
import { expect, test } from "./fixtures";

/** Synthetic profiling only. No production acceptance budgets are assigned here. */
test("F6 browser retained heap and lifecycle samples", async ({
  page,
  context,
  makeUser,
  signIn,
  seedProject,
}) => {
  test.setTimeout(180_000);
  const user = await makeUser("F6Audit");
  const id = await seedProject(user, {
    name: "F6 lifecycle",
    canvasWidth: 4096,
    canvasHeight: 4096,
  });
  await signIn(page, user);
  const cdp = await context.newCDPSession(page);
  const samples = [];
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await cdp.send("Performance.enable");
  for (let cycle = 0; cycle < 12; cycle++) {
    const t = performance.now();
    await page.goto(`/canvas/${id}?e2e=1`);
    await expect(page.getByTestId("workspace")).toHaveAttribute("data-status", "ready", {
      timeout: 45000,
    });
    const initMs = performance.now() - t;
    const box = (await page.getByTestId("artboard").boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.5);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.5, { steps: 8 });
    await page.mouse.up();
    await expect(page.getByTestId("save-status")).toHaveAttribute("data-state", "saved");
    await page.evaluate(async () => {
      await (
        window as unknown as { __dtStudio: { whenIdle(): Promise<void> } }
      ).__dtStudio.whenIdle();
    });
    const activeContexts = await page.evaluate(() =>
      (window as unknown as { __dtStudio: { glContexts(): number } }).__dtStudio.glContexts(),
    );
    await cdp.send("HeapProfiler.collectGarbage");
    const metrics = await cdp.send("Performance.getMetrics");
    const dom = await cdp.send("Memory.getDOMCounters");
    samples.push({
      cycle,
      initMs,
      activeContexts,
      metrics: Object.fromEntries(
        metrics.metrics
          .filter((m) =>
            [
              "JSHeapUsedSize",
              "JSHeapTotalSize",
              "Nodes",
              "Documents",
              "JSEventListeners",
              "TaskDuration",
            ].includes(m.name),
          )
          .map((m) => [m.name, m.value]),
      ),
      dom,
    });
    expect(activeContexts).toBe(1);
    // A real document navigation releases the previous Window; collect at the next open.
  }
  expect(errors).toEqual([]);
  const result = {
    samples,
    notes:
      "12 navigations; forced GC for attribution, not normal production behavior. CDP counts do not prove absence of all detached objects.",
  };
  console.log(JSON.stringify(result));
  if (process.env.F6_BROWSER_OUT)
    writeFileSync(process.env.F6_BROWSER_OUT, JSON.stringify(result, null, 2));
});
