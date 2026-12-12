import { describe, expect, it } from "vitest";
import {
  applyOverrides,
  assignable,
  comboFromEvent,
  comboParts,
  comboText,
  defaultBindings,
  matchShortcut,
  SHORTCUTS,
  usedBy,
} from "@/lib/drawing/shortcuts";

const ev = (
  key: string,
  m: Partial<{ meta: boolean; ctrl: boolean; shift: boolean; alt: boolean }> = {},
) => ({
  key,
  metaKey: !!m.meta,
  ctrlKey: !!m.ctrl,
  shiftKey: !!m.shift,
  altKey: !!m.alt,
});

describe("keyboard shortcuts", () => {
  it("normalises key events into combos", () => {
    expect(comboFromEvent(ev("B"))).toBe("b");
    expect(comboFromEvent(ev("z", { meta: true }))).toBe("mod+z");
    expect(comboFromEvent(ev("z", { ctrl: true }))).toBe("mod+z");
    expect(comboFromEvent(ev("Z", { meta: true, shift: true }))).toBe("mod+shift+z");
    expect(comboFromEvent(ev("?", { shift: true }))).toBe("?"); // shift is part of the symbol
    expect(comboFromEvent(ev("]"))).toBe("]");
    expect(comboFromEvent(ev("Shift", { shift: true }))).toBeNull();
    expect(comboFromEvent(ev(" "))).toBe("space");
  });

  it("matches the defaults", () => {
    const b = defaultBindings();
    expect(matchShortcut("b", b)).toBe("brush");
    expect(matchShortcut("mod+y", b)).toBe("redo");
    expect(matchShortcut("mod+shift+z", b)).toBe("redo");
    expect(matchShortcut("mod++", b)).toBe("zoomIn");
    expect(matchShortcut("q", b)).toBeNull();
  });

  it("has no clashing defaults", () => {
    const seen = new Map<string, string>();
    for (const s of SHORTCUTS)
      for (const c of s.defaults) {
        expect(seen.get(c), `${c} used twice`).toBeUndefined();
        seen.set(c, s.id);
      }
  });

  it("lets an override take a key from another action, or clear one", () => {
    const b = applyOverrides({ eraser: "b", undo: "" });
    expect(b.eraser).toEqual(["b"]);
    expect(b.brush).toEqual([]); // "b" moved to the eraser
    expect(b.undo).toEqual([]);
    expect(matchShortcut("b", b)).toBe("eraser");
    expect(usedBy("b", defaultBindings(), "eraser")).toBe("brush");
  });

  it("keeps Space and Escape for themselves", () => {
    expect(assignable("space")).toBe(false);
    expect(assignable("escape")).toBe(false);
    expect(assignable("mod+k")).toBe(true);
  });

  it("formats combos for Mac and others", () => {
    expect(comboText("mod+shift+z", true)).toBe("⌘⇧Z");
    expect(comboText("mod+shift+z", false)).toBe("Ctrl+Shift+Z");
    expect(comboParts("mod++", true)).toEqual(["⌘", "+"]);
    expect(comboText("[", false)).toBe("[");
  });
});
