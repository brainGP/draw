import type { Browser, Page } from "@playwright/test";
import { expect, test, type Seeded } from "./fixtures";

/**
 * The party games end to end with three real people (three browser contexts, each signed in
 * as a different user) against the production build and an in-memory replica set.
 */
test.describe.configure({ mode: "serial" });
test.skip(({ browserName }) => browserName !== "chromium", "multi-person flows run in Chromium");

type Person = { page: Page; user: Seeded; name: string; close: () => Promise<void> };

async function person(
  browser: Browser,
  user: Seeded,
  signIn: (page: Page, user: Seeded) => Promise<void>,
): Promise<Person> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  await signIn(page, user);
  return { page, user, name: user.name.toLowerCase(), close: () => context.close() };
}

async function threePeople(
  browser: Browser,
  makeUser: (name: string) => Promise<Seeded>,
  signIn: (page: Page, user: Seeded) => Promise<void>,
) {
  return Promise.all(
    ["Ada", "Bo", "Cy"].map(async (n) => person(browser, await makeUser(n), signIn)),
  );
}

/** The host makes a game room and the others join with its code; the host starts. */
async function startGame(
  people: Person[],
  mode: "battle" | "impostor" | "telephone",
  categories: string[] = [],
) {
  const [host, ...rest] = people;
  await host.page.goto("/canvas");
  await host.page.getByTestId(`start-${mode}`).click();
  await host.page.getByRole("button", { name: "Create room" }).click();
  await host.page.waitForURL(/\/room\/[A-Z0-9]{8}$/);
  const code = host.page.url().split("/room/")[1];
  for (const p of rest) {
    await p.page.goto(`/room/${code}`);
    await p.page.getByRole("button", { name: /^Join/ }).click();
    await expect(p.page.getByTestId("waiting-room")).toBeVisible();
  }
  await expect(host.page.getByTestId("participants").getByRole("listitem")).toHaveCount(3);
  if (categories.length) {
    // Several quick taps: each shows at once (no waiting on the server), all are kept, and
    // everyone in the room sees the same choice once it's saved.
    const group = host.page.getByRole("group", { name: "Word categories" });
    for (const c of categories) {
      await group.getByRole("button", { name: c, exact: true }).click();
      await expect(group.getByRole("button", { name: c, exact: true })).toHaveAttribute(
        "aria-pressed",
        "true",
        { timeout: 150 },
      );
    }
    for (const p of rest) {
      const theirs = p.page.getByRole("group", { name: "Word categories" });
      for (const c of categories)
        await expect(theirs.getByRole("button", { name: c, exact: true })).toHaveAttribute(
          "aria-pressed",
          "true",
        );
      await expect(theirs.getByRole("button", { name: "Everything" })).toHaveAttribute(
        "aria-pressed",
        "false",
      );
    }
  }
  await host.page.getByTestId("start-room").click();
  for (const p of people) {
    await expect(p.page.getByTestId("waiting-room")).toBeHidden({ timeout: 20_000 });
  }
  return code;
}

/** The host's "Skip ahead now" (room controls menu). */
async function skip(host: Page) {
  await host.getByRole("button", { name: "Room controls" }).click();
  await host.getByRole("menuitem", { name: "Skip ahead now" }).click();
}

async function ready(page: Page) {
  await expect(page.getByTestId("workspace")).toHaveAttribute("data-status", "ready", {
    timeout: 20_000,
  });
}

async function scribble(page: Page, dy = 0) {
  const box = (await page.getByTestId("artboard").boundingBox())!;
  const x0 = box.x + box.width * 0.35;
  const y0 = box.y + box.height * (0.5 + dy);
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  for (let i = 1; i <= 16; i++) await page.mouse.move(x0 + i * 8, y0 + Math.sin(i / 3) * 20);
  await page.mouse.up();
}

test("Draw Battle: same theme, hidden drawings, star votes, podium", async ({
  browser,
  makeUser,
  signIn,
}) => {
  const people = await threePeople(browser, makeUser, signIn);
  try {
    await startGame(people, "battle");
    // Everyone sees the same theme, then draws on their own canvas.
    const themes = await Promise.all(
      people.map(async (p) => {
        await expect(p.page.getByTestId("battle-theme")).toBeVisible();
        return p.page.getByTestId("battle-theme").locator("h1").textContent();
      }),
    );
    expect(new Set(themes).size).toBe(1);
    for (const p of people) {
      await ready(p.page);
      await expect(p.page.getByTestId("game-prompt")).toHaveText(themes[0]!);
      await scribble(p.page);
    }
    // Done from everyone ends drawing early.
    for (const p of people) await p.page.getByTestId("game-done").click();
    for (const p of people) await expect(p.page.getByTestId("battle-vote")).toBeVisible();

    // One drawing at a time, the same for everyone: all but its artist rate it, then the next.
    for (let i = 0; i < people.length; i++) {
      const artist = people[i];
      for (const p of people) {
        await expect(p.page.getByTestId("vote-drawing")).toContainText(`Drawing ${i + 1} of 3`);
      }
      // Your own drawing: no stars, just a wait.
      await expect(artist.page.getByTestId("own-drawing")).toBeVisible();
      await expect(artist.page.getByTestId("stars")).toHaveCount(0);
      for (const p of people.filter((o) => o !== artist)) {
        await expect(p.page.getByTestId("vote-drawing")).toContainText(`by ${artist.name}`);
        await p.page.getByRole("radio", { name: "4 stars" }).click();
      }
    }
    for (const p of people) {
      await expect(p.page.getByTestId("battle-results")).toBeVisible({ timeout: 15_000 });
    }
    // All got 4 stars: three drawings share first place.
    await expect(people[0].page.getByTestId("podium-1")).toHaveCount(3);
    // Each drawing on the podium has its timelapse.
    const first = people[0].page.getByTestId("podium-1").first();
    await first.getByTestId("timelapse-open").click();
    await expect(people[0].page.getByTestId("timelapse-video")).toBeVisible({ timeout: 60_000 });
    await people[0].page.keyboard.press("Escape");
    await expect(people[0].page.getByTestId("timelapse")).toBeHidden();

    // The host plays again in the same room, with everyone.
    await expect(people[1].page.getByTestId("again-wait")).toBeVisible();
    await expect(people[1].page.getByTestId("play-again")).toHaveCount(0);
    await people[0].page.getByTestId("play-again").click();
    for (const p of people) {
      await expect(p.page.getByTestId("waiting-room")).toBeVisible({ timeout: 15_000 });
    }
    await expect(people[0].page.getByTestId("participants").getByRole("listitem")).toHaveCount(3);
  } finally {
    for (const p of people) await p.close();
  }
});

test("Impostor: one secret impostor, two strokes a turn, vote, last guess", async ({
  browser,
  makeUser,
  signIn,
}) => {
  const people = await threePeople(browser, makeUser, signIn);
  try {
    await startGame(people, "impostor", ["Animals", "Food", "Space"]);
    const roles = await Promise.all(
      people.map(async (p) => {
        const card = p.page.getByTestId("impostor-role");
        await expect(card).toBeVisible();
        return card.getAttribute("data-role");
      }),
    );
    expect(roles.filter((r) => r === "impostor")).toHaveLength(1);
    const impostor = people[roles.indexOf("impostor")];
    const artist = people.find((p) => p !== impostor)!;
    const word = await artist.page.getByTestId("impostor-word").textContent();
    await expect(impostor.page.getByText(word!, { exact: true })).toHaveCount(0);

    await skip(people[0].page);
    for (const p of people) await ready(p.page);
    // 3 people, one turn each: whoever's turn it is draws two strokes, then it passes on.
    for (let turn = 0; turn < 3; turn++) {
      let drawer: Person | undefined;
      await expect(async () => {
        for (const p of people) {
          if (await p.page.getByTestId("your-turn").isVisible()) drawer = p;
        }
        expect(drawer).toBeTruthy();
      }).toPass({ timeout: 15_000 });
      await scribble(drawer!.page, (turn % 3) * 0.08 - 0.08);
      // Still their turn after the first stroke.
      await expect(drawer!.page.getByTestId("your-turn")).toHaveText("1 more stroke!");
      await scribble(drawer!.page, (turn % 3) * 0.08 - 0.04);
      await expect(drawer!.page.getByTestId("your-turn")).toBeHidden({ timeout: 15_000 });
      drawer = undefined;
    }

    for (const p of people) await expect(p.page.getByTestId("impostor-vote")).toBeVisible();
    for (const p of people) {
      const target = p === impostor ? artist : impostor;
      await p.page.getByTestId(`accuse-${target.name}`).click();
      // Voted (or, after the very last vote, the game has already moved on).
      await expect(
        p.page
          .locator(`[data-testid="accuse-${target.name}"][aria-pressed="true"]`)
          .or(p.page.getByTestId("impostor-guess")),
      ).toBeVisible();
    }
    // Caught: the impostor gets one guess, and misses.
    await expect(impostor.page.getByTestId("impostor-guess")).toBeVisible();
    await impostor.page.getByLabel("Your guess").fill("definitely not it");
    await impostor.page.getByRole("button", { name: "Guess" }).click();
    for (const p of people) {
      await expect(p.page.getByTestId("impostor-results")).toHaveAttribute(
        "data-winner",
        "artists",
      );
    }
    await expect(impostor.page.getByText("You lose this time")).toBeVisible();
    await expect(artist.page.getByText("You win!")).toBeVisible();
    // Plain reveal: who it was (with their picture), and the word on its own.
    await expect(artist.page.getByTestId("impostor-reveal")).toHaveText(
      `${impostor.name} was the impostor`,
    );
    await expect(impostor.page.getByTestId("impostor-reveal")).toHaveText("You were the impostor");
    const shown = (await artist.page.getByTestId("impostor-word-reveal").textContent())!;
    expect(shown.toLowerCase()).toBe(word!.toLowerCase());
    expect(shown[0]).toBe(shown[0].toUpperCase());
    // Who voted for whom: the impostor's row carries the two artists' pictures.
    const impostorId = await impostor.page.evaluate(async () => {
      const r = await fetch("/api/me");
      return ((await r.json()) as { user: { id: string } }).user.id;
    });
    await expect(
      artist.page.getByTestId(`tally-${impostorId}`).getByLabel(/^Voted for by /),
    ).toBeVisible();
    await expect(artist.page.getByTestId("vote-tally").locator("li")).toHaveCount(3);
    // No game-name tag on the screens around the game any more.
    await expect(
      artist.page.getByTestId("impostor-results").getByText("Impostor", { exact: true }),
    ).toHaveCount(1); // the chip on the impostor's row
    // The drawing made together, as a timelapse.
    await artist.page.getByRole("button", { name: "Timelapse of Your drawing together" }).click();
    await expect(artist.page.getByTestId("timelapse-video")).toBeVisible({ timeout: 60_000 });
  } finally {
    for (const p of people) await p.close();
  }
});

test("Impostor: a tie, everyone picks another round, then the vote decides", async ({
  browser,
  makeUser,
  signIn,
}) => {
  const people = await threePeople(browser, makeUser, signIn);
  /** Everyone's turn: whoever's turn it is draws two strokes. */
  const turns = async () => {
    for (let turn = 0; turn < 3; turn++) {
      let drawer: Person | undefined;
      await expect(async () => {
        for (const p of people) {
          if (await p.page.getByTestId("your-turn").isVisible()) drawer = p;
        }
        expect(drawer).toBeTruthy();
      }).toPass({ timeout: 15_000 });
      await scribble(drawer!.page, (turn % 3) * 0.08 - 0.08);
      await scribble(drawer!.page, (turn % 3) * 0.08 - 0.04);
      await expect(drawer!.page.getByTestId("your-turn")).toBeHidden({ timeout: 15_000 });
    }
  };
  try {
    await startGame(people, "impostor");
    const roles = await Promise.all(
      people.map((p) => p.page.getByTestId("impostor-role").getAttribute("data-role")),
    );
    const impostor = people[roles.indexOf("impostor")];
    const artist = people.find((p) => p !== impostor)!;
    await skip(people[0].page);
    for (const p of people) await ready(p.page);
    await turns();

    // Everyone votes for the next person: 1–1–1.
    for (const p of people) await expect(p.page.getByTestId("impostor-vote")).toBeVisible();
    for (let k = 0; k < 3; k++)
      await people[k].page.getByTestId(`accuse-${people[(k + 1) % 3].name}`).click();
    for (const p of people) await expect(p.page.getByTestId("impostor-tie")).toBeVisible();

    // Everyone picks; a pick shows at once, and everyone sees each other's.
    await people[0].page.getByTestId("tie-vote").click();
    await expect(people[0].page.getByTestId("tie-vote")).toHaveAttribute("aria-pressed", "true", {
      timeout: 150,
    });
    await expect(people[1].page.getByTestId("tie-vote-count")).toHaveAttribute("data-count", "1");
    await people[0].page.getByTestId("tie-draw").click(); // changed their mind
    await people[1].page.getByTestId("tie-draw").click();
    await people[2].page.getByTestId("tie-vote").click();

    // Most picked another round: one more turn each, then a vote between everyone.
    for (const p of people) await ready(p.page);
    await expect(people[0].page.getByTestId("game-banner")).toContainText("One more round");
    await turns();
    for (const p of people) {
      await expect(p.page.getByTestId("impostor-vote")).toHaveAttribute("data-runoff", "false");
    }
    for (const p of people) {
      const target = p === impostor ? artist : impostor;
      await p.page.getByTestId(`accuse-${target.name}`).click();
    }
    await expect(impostor.page.getByTestId("impostor-guess")).toBeVisible();
    await impostor.page.getByLabel("Your guess").fill("definitely not it");
    await impostor.page.getByRole("button", { name: "Guess" }).click();
    await expect(artist.page.getByTestId("impostor-results")).toHaveAttribute(
      "data-winner",
      "artists",
    );
    await expect(artist.page.getByTestId("vote-tally")).toBeVisible();
  } finally {
    for (const p of people) await p.close();
  }
});

test("Telephone: write, draw, guess, then the host reveals every chain", async ({
  browser,
  makeUser,
  signIn,
}) => {
  const people = await threePeople(browser, makeUser, signIn);
  try {
    await startGame(people, "telephone");
    for (const p of people) {
      await expect(p.page.getByTestId("telephone-text")).toHaveAttribute("data-kind", "write");
      await p.page.getByTestId("telephone-input").fill(`${p.name} juggles pineapples`);
      await p.page.getByTestId("telephone-send").click();
    }
    // Each draws someone else's sentence.
    for (const p of people) {
      await ready(p.page);
      const prompt = await p.page.getByTestId("game-prompt").textContent();
      expect(prompt).toContain("juggles pineapples");
      expect(prompt).not.toContain(p.name);
      await scribble(p.page);
    }
    for (const p of people) await p.page.getByTestId("game-done").click();
    // Each describes the drawing before theirs.
    for (const p of people) {
      await expect(p.page.getByTestId("telephone-text")).toHaveAttribute("data-kind", "guess");
      await expect(
        p.page.getByTestId("guess-drawing").getByTestId("peek-artboard"),
      ).toHaveAttribute("data-status", "ready", { timeout: 20_000 });
      await p.page.getByTestId("telephone-input").fill("someone juggling fruit");
      await p.page.getByTestId("telephone-send").click();
    }
    const host = people[0].page;
    await expect(host.getByTestId("telephone-reveal")).toBeVisible();
    await expect(people[1].page.getByText("The host is showing the chains")).toBeVisible();
    for (let i = 0; i < 9; i++) await host.getByTestId("reveal-next").click();
    for (const p of people) await expect(p.page.getByTestId("telephone-results")).toBeVisible();
    await expect(host.getByRole("tab")).toHaveCount(3);
  } finally {
    for (const p of people) await p.close();
  }
});
