import { describe, expect, it, vi } from "vitest";
import {
  clipboard,
  clipboardHolds,
  clipToken,
  pasteOffset,
  pasteTargets,
  type Clip,
} from "@/lib/drawing/clipboard";
import { applyOverrides, comboFromEvent, matchShortcut } from "@/lib/drawing/shortcuts";

/**
 * Copy, cut and paste with the select tool. Before this, Ctrl/⌘+C, X and V did nothing with a
 * selection (there were no such actions), and there was no Copy or Paste button for touch.
 */
const key = (k: string, mod = true) => ({
  key: k,
  metaKey: false,
  ctrlKey: mod,
  shiftKey: false,
  altKey: false,
});

describe("copy, cut and paste shortcuts", () => {
  it("Ctrl/⌘+C, X and V copy, cut and paste", () => {
    const b = applyOverrides({});
    expect(matchShortcut(comboFromEvent(key("c")), b)).toBe("copy");
    expect(matchShortcut(comboFromEvent(key("x")), b)).toBe("cut");
    expect(matchShortcut(comboFromEvent(key("v")), b)).toBe("paste");
    // Plain V stays the select tool.
    expect(matchShortcut(comboFromEvent(key("v", false)), b)).toBe("select");
  });
});

describe("what's on the system clipboard", () => {
  const clip = { id: "abc" };
  it("knows its own marker, and leaves pictures and other text alone", () => {
    expect(clipboardHolds(clipToken(clip), false, clip)).toBe("ours");
    expect(clipboardHolds(clipToken({ id: "older" }), false, clip)).toBe("other");
    expect(clipboardHolds("hello", false, clip)).toBe("other");
    // A picture copied in another app wins (it's added as an image layer).
    expect(clipboardHolds(clipToken(clip), true, clip)).toBe("other");
    // Nothing readable: paste the selection.
    expect(clipboardHolds("", false, clip)).toBe("unknown");
    expect(clipboardHolds(null, false, clip)).toBe("unknown");
    expect(clipboardHolds(clipToken(clip), false, null)).toBe("other");
  });
});

describe("where a paste lands", () => {
  const bounds = { x: 100, y: 100, w: 50, h: 20 };
  it("a little further each time while the original is on screen", () => {
    const view = { x: 0, y: 0, w: 800, h: 600 };
    expect(pasteOffset(bounds, view, 1, 16)).toEqual({ dx: 16, dy: 16 });
    expect(pasteOffset(bounds, view, 3, 16)).toEqual({ dx: 48, dy: 48 });
  });
  it("in the middle of the screen when the original is out of view", () => {
    const view = { x: 1000, y: 1000, w: 400, h: 300 };
    // Centre (125, 110) → (1200, 1150).
    expect(pasteOffset(bounds, view, 1, 16)).toEqual({ dx: 1075, dy: 1040 });
  });
});

describe("which layers a paste goes on", () => {
  const clip = (
    parts: { layerId: string; image: boolean }[],
  ): Pick<Clip, "parts" | "canvasId"> => ({
    canvasId: "c1",
    parts: parts.map((p) => ({ ...p, ops: [] })),
  });
  const layers = [
    { id: "L1", image: false, editable: true },
    { id: "L2", image: false, editable: true },
    { id: "P", image: true, editable: true },
    { id: "LOCK", image: false, editable: false },
  ];
  it("back on its own layers on the same canvas", () => {
    expect(
      pasteTargets(
        clip([
          { layerId: "L1", image: false },
          { layerId: "L2", image: false },
        ]),
        "c1",
        layers,
        "L2",
      ),
    ).toEqual({ targets: ["L1", "L2"] });
  });
  it("on the current layer on another canvas, or when its layer can't take it", () => {
    expect(pasteTargets(clip([{ layerId: "L1", image: false }]), "c2", layers, "L2")).toEqual({
      targets: ["L2"],
    });
    expect(pasteTargets(clip([{ layerId: "LOCK", image: false }]), "c1", layers, "L1")).toEqual({
      targets: ["L1"],
    });
    expect(pasteTargets(clip([{ layerId: "gone", image: false }]), "c1", layers, "L2")).toEqual({
      targets: ["L2"],
    });
  });
  it("says why when the current layer can't take it", () => {
    expect(
      pasteTargets(clip([{ layerId: "x", image: false }]), "c2", layers, "LOCK"),
    ).toHaveProperty("reason");
    expect(pasteTargets(clip([{ layerId: "x", image: false }]), "c2", layers, "P")).toEqual({
      reason: "Pick a drawing layer to paste on.",
    });
    expect(pasteTargets(clip([{ layerId: "x", image: true }]), "c2", layers, "L1")).toHaveProperty(
      "reason",
    );
    expect(pasteTargets(clip([{ layerId: "x", image: true }]), "c2", layers, "P")).toEqual({
      targets: ["P"],
    });
  });
});

describe("the tab's clipboard", () => {
  it("serializes issued system writes, skips superseded requests, and leaves the newest marker last", async () => {
    let release!: () => void;
    const pending = new Promise<void>((r) => {
      release = r;
    });
    const writes: string[] = [];
    const first = clipboard.writeSystem(
      clipboard.beginCopy(),
      () => true,
      async () => {
        await pending;
        writes.push("first");
      },
    );
    // Let the browser call begin; it cannot be canceled once issued.
    await Promise.resolve();
    const stale = vi.fn(async () => {
      writes.push("stale");
    });
    const second = clipboard.writeSystem(clipboard.beginCopy(), () => true, stale);
    const third = clipboard.writeSystem(
      clipboard.beginCopy(),
      () => true,
      async () => {
        writes.push("latest");
      },
    );
    release();
    expect(await first).toBe(false);
    expect(await second).toBe(false);
    expect(await third).toBe(true);
    expect(stale).not.toHaveBeenCalled();
    expect(writes).toEqual(["first", "latest"]);
  });

  it("rechecks lifecycle after waiting, and denied writes do not poison subsequent copies", async () => {
    let release!: () => void;
    const pending = new Promise<void>((r) => {
      release = r;
    });
    const first = clipboard.writeSystem(
      clipboard.beginCopy(),
      () => true,
      () => pending,
    );
    await Promise.resolve();
    let live = true;
    const write = vi.fn(async () => {});
    const next = clipboard.writeSystem(clipboard.beginCopy(), () => live, write);
    live = false;
    release();
    await first;
    expect(await next).toBe(false);
    expect(write).not.toHaveBeenCalled();
    expect(
      await clipboard.writeSystem(
        clipboard.beginCopy(),
        () => true,
        async () => {
          throw new Error("denied");
        },
      ),
    ).toBe(false);
    expect(await clipboard.writeSystem(clipboard.beginCopy(), () => true, write)).toBe(true);
    expect(write).toHaveBeenCalledOnce();
  });

  it("tells listeners when something is copied", () => {
    let seen = 0;
    const off = clipboard.subscribe(() => seen++);
    clipboard.set({
      id: "1",
      canvasId: "c1",
      parts: [],
      brushes: {},
      bounds: { x: 0, y: 0, w: 1, h: 1 },
      pastes: 0,
    });
    expect(clipboard.get()?.id).toBe("1");
    clipboard.set(null);
    off();
    clipboard.set(null);
    expect(seen).toBe(2);
  });
});
