/**
 * A full room, seen by the host: 15 bots and you, in every game, on a phone and a desktop.
 * Takes a screenshot of each phase (to LOAD_SHOTS) and checks nothing spills off the screen
 * sideways. Bots play through the API; you (the host) move the game on.
 *
 *   MODES=impostor,battle,telephone,relay,side-by-side
 */
import { writeFileSync } from "node:fs";
import { chromium, devices, type Page } from "@playwright/test";
import { afterAll, beforeAll, it } from "vitest";
import {
  BotCanvas,
  call,
  makeBots,
  penPath,
  setupRoom,
  sleep,
  startEnv,
  type Bot,
  type Env,
  type RoomJson,
} from "./harness";

const MODES = (process.env.MODES ?? "impostor,battle,telephone,relay,side-by-side").split(",");
const SHOTS = process.env.LOAD_SHOTS ?? ".";
const OUT = process.env.LOAD_OUT;

let env: Env;
beforeAll(async () => {
  env = await startEnv();
});
afterAll(async () => {
  await env?.stop();
});

type Game = { phase: string; step?: number } | null;
const roomOf = async (bot: Bot, id: string) =>
  ((await call(env, bot, `/api/rooms/${id}`)).json as { room: RoomJson & { game: Game } }).room;
const act = (bot: Bot, id: string, json: Record<string, unknown>) =>
  call(env, bot, `/api/rooms/${id}`, { method: "PATCH", json });

/** Something wider than the screen, or text cut off: what a crowded room tends to break. */
async function overflow(page: Page) {
  return page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const wide: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>("body *")) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const style = getComputedStyle(el);
      if (style.position === "fixed" && r.right <= vw + 1) continue;
      if (
        r.right > vw + 2 &&
        !el.closest("[data-scroll],.overflow-x-auto,.overflow-auto,.overflow-x-scroll")
      ) {
        const id = el.dataset.testid ?? el.getAttribute("aria-label") ?? el.tagName.toLowerCase();
        wide.push(`${id} → ${Math.round(r.right)}px`);
      }
    }
    return {
      pageWidth: document.documentElement.scrollWidth,
      viewport: vw,
      sideways: document.documentElement.scrollWidth > vw + 1,
      wide: [...new Set(wide)].slice(0, 8),
    };
  });
}

it("ui16", async () => {
  const browser = await chromium.launch({
    args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"],
  });
  const report: Record<string, unknown>[] = [];
  for (const mode of MODES) {
    const people = await makeBots(env, 16, `${mode.slice(0, 4)}-`);
    // Names as long as people really pick.
    const host = people[0];
    const room = await setupRoom(env, people, mode, {}, false);
    const pages: Record<string, Page> = {};
    for (const [name, device] of [
      ["phone", devices["iPhone 13 Mini"]],
      ["desktop", { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } }],
    ] as const) {
      const { defaultBrowserType: _d, ...d } = device as typeof device & {
        defaultBrowserType?: string;
      };
      void _d;
      const ctx = await browser.newContext(d);
      await ctx.addCookies([
        {
          name: "authjs.session-token",
          value: host.cookie,
          url: env.base,
          httpOnly: true,
          sameSite: "Lax",
        },
      ]);
      const page = await ctx.newPage();
      await page.goto(`${env.base}/room/${room.code}`);
      pages[name] = page;
    }
    const shoot = async (tag: string) => {
      await sleep(900);
      for (const [name, page] of Object.entries(pages)) {
        await page
          .screenshot({ path: `${SHOTS}/${mode}-${tag}-${name}.png`, fullPage: name === "phone" })
          .catch(() => page.screenshot({ path: `${SHOTS}/${mode}-${tag}-${name}.png` }))
          .catch(() => undefined);
        report.push({ mode, tag, device: name, ...(await overflow(page)) });
        if (OUT) writeFileSync(OUT, JSON.stringify(report, null, 2));
      }
    };
    await shoot("waiting");
    await act(host, room.id, { action: "start" });

    let r = await roomOf(host, room.id);
    const shotPhases = new Map<string, number>();
    const draw = async (p: Bot, canvasId: string, j: number) => {
      const c = await BotCanvas.open(env, p, canvasId);
      const upd = c.stroke(
        penPath(90, 500 + (j % 4) * 220, 300 + Math.floor(j / 4) * 160, j),
        0xe0457b + j * 9000,
      );
      await call(env, p, `/api/projects/${canvasId}/updates`, { bytes: upd });
    };
    for (let i = 0; i < 90 && r.status === "live"; i++) {
      const g = r.game;
      // Bots do their part first, so the screen shows a busy room.
      if (!g && i === 0) {
        await Promise.all(
          people
            .slice(1, 8)
            .map((p, j) =>
              draw(
                p,
                r.participants.find((x) => x.userId === p.id)?.canvasId ??
                  r.participants[0].canvasId!,
                j,
              ),
            ),
        ).catch(() => undefined);
      }
      if (g?.phase === "vote" && mode === "impostor") {
        await Promise.all(
          people
            .slice(1)
            .map((p, j) => act(p, room.id, { action: "vote", target: people[(j % 3) + 1].id })),
        );
      }
      if (g?.phase === "vote" && mode === "battle") {
        await Promise.all(
          people.slice(1).flatMap((p, j) =>
            r.participants
              .filter((x) => x.userId !== p.id && x.canvasId)
              .map((x) =>
                act(p, room.id, {
                  action: "vote",
                  target: x.canvasId,
                  stars: ((j + x.userId.charCodeAt(x.userId.length - 1)) % 5) + 1,
                }),
              ),
          ),
        );
      }
      if (g && (mode === "telephone" || (mode === "battle" && g.phase === "draw"))) {
        await Promise.all(
          people.slice(1).map(async (p, j) => {
            const mine = (await roomOf(p, room.id)) as unknown as {
              game: { task: { kind: string; canvasId: string | null } | null };
              participants: { userId: string; canvasId: string | null }[];
            };
            const task = mine.game?.task;
            if (mode === "battle") {
              const c = mine.participants.find((x) => x.userId === p.id)?.canvasId;
              if (c) await draw(p, c, j);
              return;
            }
            if (!task) return;
            if (task.kind === "draw" && task.canvasId) {
              await draw(p, task.canvasId, j);
              await act(p, room.id, { action: "done" });
            } else {
              await act(p, room.id, {
                action: "submit",
                text: `${p.name.slice(0, 6)} rides a bike to the moon`,
              });
            }
          }),
        ).catch(() => undefined);
      }
      const phase = g?.phase ?? `round`;
      const n = shotPhases.get(phase) ?? 0;
      if (n < 2) {
        shotPhases.set(phase, n + 1);
        await shoot(`${String(i).padStart(2, "0")}-${phase}`);
      }
      await act(host, room.id, { action: "next" });
      r = await roomOf(host, room.id);
    }
    await shoot("end");
    for (const p of Object.values(pages)) await p.context().close();
  }
  await browser.close();
  if (OUT) writeFileSync(OUT, JSON.stringify(report, null, 2));
});
