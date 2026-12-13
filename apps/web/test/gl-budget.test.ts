import { describe, expect, it } from "vitest";
import {
  activeGlContexts,
  PREVIEW_SLOTS_DESKTOP,
  PREVIEW_SLOTS_TOUCH,
  previewSlots,
  SlotPool,
  trackGlContext,
} from "@/lib/drawing/gl-budget";

const win = (coarse: boolean) => ({ matchMedia: () => ({ matches: coarse }) }) as unknown as Window;

describe("WebGL preview budget", () => {
  it("gives phones fewer live previews than computers", () => {
    expect(previewSlots(win(true))).toBe(PREVIEW_SLOTS_TOUCH);
    expect(previewSlots(win(false))).toBe(PREVIEW_SLOTS_DESKTOP);
    // Android Chrome keeps ~8 contexts: previews + the drawing canvas stay well under it.
    expect(PREVIEW_SLOTS_TOUCH + 1).toBeLessThan(8);
  });

  it("grants up to the limit, then hands freed slots to the longest waiter", () => {
    const pool = new SlotPool(2);
    const got: string[] = [];
    const a = pool.acquire(() => got.push("a"));
    pool.acquire(() => got.push("b"));
    const c = pool.acquire(() => got.push("c"));
    pool.acquire(() => got.push("d"));
    expect(got).toEqual(["a", "b"]);
    c(); // c gives up waiting: never granted
    a();
    expect(got).toEqual(["a", "b", "d"]);
    expect(pool.inUse).toBe(2);
    a(); // releasing twice is harmless
    expect(pool.inUse).toBe(2);
  });

  it("counts live renderers once each", () => {
    const before = activeGlContexts();
    const done = trackGlContext();
    expect(activeGlContexts()).toBe(before + 1);
    done();
    done();
    expect(activeGlContexts()).toBe(before);
  });
});
