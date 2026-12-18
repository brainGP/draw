import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";

/**
 * Cross-browser and device checks for the drawing workspace, run in Chromium, Firefox and
 * WebKit (Safari's engine) on desktop, and in iPhone, iPad and Galaxy Tab emulation (see
 * playwright.config.ts). Emulation is not a real device: Apple Pencil, S Pen, palm contact
 * and real frame timing still need a try on the hardware.
 *
 * Pointer input here is dispatched from the page (pen, finger and mouse alike), one event per
 * animation frame, so every engine sees the same events.
 */

type Step = {
  type: "pointerdown" | "pointermove" | "pointerup";
  id: number;
  kind: "mouse" | "pen" | "touch";
  /** Canvas px. */
  x: number;
  y: number;
  primary?: boolean;
  pressure?: number;
};

const handle = <T>(page: Page, fn: string, ...args: number[]) =>
  page.evaluate(
    ([f, a]) =>
      (
        (window as unknown as { __dtStudio: Record<string, (...x: number[]) => unknown> })
          .__dtStudio[f as string] as (...x: number[]) => T
      )(...(a as number[])),
    [fn, args] as const,
  ) as Promise<T>;
const colour = (page: Page, x: number, y: number) => handle<number | null>(page, "colorAt", x, y);
const rgb = (c: number | null) => [(c! >> 16) & 255, (c! >> 8) & 255, c! & 255];
const near = (c: number | null, want: number, tol = 24) =>
  rgb(c).every((v, i) => Math.abs(v - rgb(want)[i]) <= tol);
const WHITE = 0xffffff;

/** Sends the steps to the artboard, one per animation frame. */
async function play(page: Page, steps: Step[]) {
  await page.evaluate(async (list) => {
    const h = (window as unknown as { __dtStudio: Record<string, (...a: number[]) => unknown> })
      .__dtStudio;
    const canvas = document.querySelector<HTMLCanvasElement>('[data-testid="artboard"]')!;
    const frame = () => new Promise((r) => requestAnimationFrame(r));
    for (const s of list) {
      const p = h.toClient(s.x, s.y) as { x: number; y: number };
      const down = s.type !== "pointerup";
      canvas.dispatchEvent(
        new PointerEvent(s.type, {
          bubbles: true,
          cancelable: true,
          composed: true,
          pointerId: s.id,
          pointerType: s.kind,
          isPrimary: s.primary ?? true,
          clientX: p.x,
          clientY: p.y,
          button: s.type === "pointermove" ? -1 : 0,
          buttons: down ? 1 : 0,
          pressure: down ? (s.pressure ?? 0.5) : 0,
          width: s.kind === "touch" ? 20 : 1,
          height: s.kind === "touch" ? 20 : 1,
        }),
      );
      await frame();
    }
  }, steps);
}

const line = (
  kind: Step["kind"],
  id: number,
  from: [number, number],
  to: [number, number],
  n: number,
  lift = true,
): Step[] => {
  const steps: Step[] = [{ type: "pointerdown", id, kind, x: from[0], y: from[1] }];
  for (let i = 1; i <= n; i++)
    steps.push({
      type: "pointermove",
      id,
      kind,
      x: from[0] + ((to[0] - from[0]) * i) / n,
      y: from[1] + ((to[1] - from[1]) * i) / n,
      // A pen with real, changing pressure (a steady value would keep it unclassified).
      pressure: kind === "pen" ? 0.4 + (i % 5) * 0.05 : undefined,
    });
  if (lift) steps.push({ type: "pointerup", id, kind, x: to[0], y: to[1] });
  return steps;
};

async function open(page: Page, id: { toString(): string }) {
  await page.goto(`/canvas/${id}?e2e=1`);
  await expect(page.getByTestId("workspace")).toHaveAttribute("data-status", "ready", {
    timeout: 45_000,
  });
}

test("predicted ink runs ahead of the pen while drawing and is never kept", async ({
  page,
  makeUser,
  signIn,
  seedProject,
}) => {
  const ada = await makeUser("Ada");
  const id = await seedProject(ada, { name: "Ahead", canvasWidth: 800, canvasHeight: 600 });
  await signIn(page, ada);
  await open(page, id);

  // A pen stroke left to right, held down at the end.
  await play(page, line("pen", 7, [100, 300], [400, 300], 30, false));
  const tail = await handle<{
    from: { x: number };
    raw: { x: number };
    ahead: { x: number };
  } | null>(page, "inkAhead");
  expect(tail).not.toBeNull();
  // Ahead of the ink, in the direction of travel.
  expect(tail!.ahead.x).toBeGreaterThan(tail!.from.x);
  expect(await handle<number>(page, "inkAheadPixels")).toBeGreaterThan(0);

  await play(page, [{ type: "pointerup", id: 7, kind: "pen", x: 400, y: 300 }]);
  await expect.poll(() => handle<number>(page, "opCount")).toBe(1);
  expect(await handle<unknown>(page, "inkAhead")).toBeNull();
  expect(await handle<number>(page, "inkAheadPixels")).toBe(0);
  await handle(page, "whenIdle");
  // The stroke is there, and nothing past where the pen lifted.
  expect(near(await colour(page, 250, 300), WHITE)).toBe(false);
  expect(near(await colour(page, 440, 300), WHITE)).toBe(true);
});

test("a finger draws, two fingers move the view and draw nothing", async ({
  page,
  makeUser,
  signIn,
  seedProject,
}) => {
  const ada = await makeUser("Ada");
  const id = await seedProject(ada, { name: "Fingers", canvasWidth: 800, canvasHeight: 600 });
  await signIn(page, ada);
  await open(page, id);

  await play(page, line("touch", 21, [100, 200], [300, 200], 12));
  await expect.poll(() => handle<number>(page, "opCount")).toBe(1);

  // Two fingers: down, apart, up. The first finger's start is dropped, not drawn.
  await play(page, [
    { type: "pointerdown", id: 31, kind: "touch", x: 350, y: 400 },
    { type: "pointerdown", id: 32, kind: "touch", x: 450, y: 400, primary: false },
    ...[1, 2, 3, 4, 5, 6].flatMap((i): Step[] => [
      { type: "pointermove", id: 31, kind: "touch", x: 350 - i * 10, y: 400 },
      { type: "pointermove", id: 32, kind: "touch", x: 450 + i * 10, y: 400, primary: false },
    ]),
    { type: "pointerup", id: 32, kind: "touch", x: 510, y: 400, primary: false },
    { type: "pointerup", id: 31, kind: "touch", x: 290, y: 400 },
  ]);
  await page.waitForTimeout(300);
  expect(await handle<number>(page, "opCount")).toBe(1);
  expect(await handle<unknown>(page, "inkAhead")).toBeNull();
});

test("the page itself doesn't zoom, refresh or show tap highlights while drawing", async ({
  page,
  makeUser,
  signIn,
  seedProject,
}) => {
  const ada = await makeUser("Ada");
  const id = await seedProject(ada, { name: "Still", canvasWidth: 800, canvasHeight: 600 });
  await signIn(page, ada);
  await open(page, id);

  const css = await page.evaluate(() => {
    const ws = getComputedStyle(document.querySelector('[data-testid="workspace"]')!);
    const art = getComputedStyle(document.querySelector('[data-testid="artboard"]')!);
    return {
      html: getComputedStyle(document.documentElement).overscrollBehaviorY,
      workspace: ws.touchAction,
      artboard: art.touchAction,
    };
  });
  expect(css.html).toBe("none");
  expect(css.workspace).toBe("manipulation");
  expect(css.artboard).toBe("none");
  // Safari's page pinch (gesture events) is cancelled; elsewhere the event isn't used.
  const cancelled = await page.evaluate(() => {
    const e = new Event("gesturestart", { cancelable: true });
    document.dispatchEvent(e);
    return e.defaultPrevented;
  });
  expect(cancelled).toBe(true);

  // Leaving the workspace gives the page its normal behaviour back.
  await page.goto("/canvas");
  expect(
    await page.evaluate(() => getComputedStyle(document.documentElement).overscrollBehaviorY),
  ).not.toBe("none");
});
