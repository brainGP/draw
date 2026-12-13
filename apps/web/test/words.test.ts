import { describe, expect, it } from "vitest";
import {
  categoriesOf,
  pickWord,
  randomIdea,
  randomPrompt,
  randomTheme,
  withArticle,
  WORD_CATEGORIES,
  WORD_CATEGORY_NAMES,
} from "@/lib/games/words";

describe("game words", () => {
  it("has plenty of words in every category", () => {
    for (const c of WORD_CATEGORY_NAMES)
      expect(WORD_CATEGORIES[c].length).toBeGreaterThanOrEqual(25);
    const all = WORD_CATEGORY_NAMES.flatMap((c) => [...WORD_CATEGORIES[c]]);
    expect(all.length).toBeGreaterThan(500);
  });

  it("picks only from the chosen categories (none or unknown: all)", () => {
    for (let i = 0; i < 200; i++) {
      const { word, category } = pickWord(["Food", "Vehicles"]);
      expect(["Food", "Vehicles"]).toContain(category);
      expect((WORD_CATEGORIES[category] as readonly string[]).includes(word)).toBe(true);
    }
    expect(categoriesOf([])).toEqual(WORD_CATEGORY_NAMES);
    expect(categoriesOf(["Nope"])).toEqual(WORD_CATEGORY_NAMES);
    expect(categoriesOf(["Space", "Nope"])).toEqual(["Space"]);
  });

  it("makes random sentences, with someone from the chosen categories", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 100; i++) {
      const s = randomPrompt(["Animals", "Food"]);
      seen.add(s);
      expect(s).toMatch(/^an? /);
      expect(s).not.toMatch(/[{}]/);
      expect(WORD_CATEGORIES.Animals.some((w) => s.startsWith(withArticle(w) + " "))).toBe(true);
    }
    expect(seen.size).toBeGreaterThan(90);
    expect(randomTheme(["Fantasy"])).not.toMatch(/[{}]/);
    expect(randomIdea()).toMatch(/^[A-Z]/);
  });

  it("puts the right article in front", () => {
    expect(withArticle("owl")).toBe("an owl");
    expect(withArticle("cat")).toBe("a cat");
    expect(withArticle("unicorn")).toBe("a unicorn");
    expect(withArticle("umbrella")).toBe("an umbrella");
    expect(withArticle("UFO")).toBe("UFO");
  });
});
