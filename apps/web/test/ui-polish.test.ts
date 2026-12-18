import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { nextHeld } from "@/lib/ui/held";
import {
  applyUiVisibility,
  tabTogglesUi,
  UI_VISIBILITY_KEY,
  UI_VISIBILITY_SCRIPT,
} from "@/lib/drawing/ui-visibility";

const ROOT = join(__dirname, "..");

function tsxFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return tsxFiles(p);
    return p.endsWith(".tsx") ? [p] : [];
  });
}

describe("dialogs keep what they showed while they animate closed", () => {
  const open = { title: "New canvas", children: "form" as unknown };

  it("follows the live values while open", () => {
    const live = { title: "Rename canvas", children: "other" as unknown };
    expect(nextHeld(open, live, true)).toBe(live);
    // A dialog that keeps its own state (no open prop) is treated as open.
    expect(nextHeld(open, live, undefined)).toBe(live);
  });

  it("keeps the last open values once closed, even when the caller empties them", () => {
    // `{open && <Form />}` renders `false`; `project={null}` drops the subject.
    const emptied = { title: "New canvas", children: false as unknown };
    expect(nextHeld(open, emptied, false)).toBe(open);
  });

  it("returns the same object when nothing changed (no render loop)", () => {
    const same = { title: "New canvas", children: open.children };
    expect(nextHeld(open, same, true)).toBe(open);
  });
});

describe("pop-ups are written so they can animate closed", () => {
  const files = [...tsxFiles(join(ROOT, "components")), ...tsxFiles(join(ROOT, "app"))];

  it("every DialogContent sits in the shared Dialog (which tells it when it's closing)", () => {
    for (const f of files) {
      const src = readFileSync(f, "utf8");
      if (!src.includes("<DialogContent") || f.endsWith("components/ui/dialog.tsx")) continue;
      expect(src, f).toMatch(/import \{[^}]*\bDialog\b[^}]*\} from "@\/components\/ui\/dialog"/);
    }
  });

  it("no dialog's content is unmounted the moment it closes", () => {
    for (const f of files) {
      const src = readFileSync(f, "utf8");
      expect(src, f).not.toMatch(/\{\s*\w+\s*&&\s*\(?\s*<DialogContent/);
      // A dialog component mounted only while open has no closing animation.
      expect(src, f).not.toMatch(/\{\s*\w+Open\s*&&\s*\(?\s*<\w+Dialog\b[^>]*open=/);
    }
  });
});

describe("hide tools", () => {
  const ev = (over: Partial<Parameters<typeof tabTogglesUi>[0]> = {}) => ({
    key: "Tab",
    shiftKey: false,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    target: null as unknown,
    ...over,
  });
  const body = { tagName: "BODY" };

  it("Tab on the page or the canvas hides or shows the tools", () => {
    expect(tabTogglesUi(ev({ target: body }), body)).toBe(true);
    expect(tabTogglesUi(ev({ target: { tagName: "CANVAS" } }), body)).toBe(true);
  });

  it("leaves Tab alone on a control, with a modifier, and for Shift+Tab", () => {
    expect(tabTogglesUi(ev({ target: { tagName: "BUTTON" } }), body)).toBe(false);
    expect(tabTogglesUi(ev({ target: { tagName: "INPUT" } }), body)).toBe(false);
    expect(tabTogglesUi(ev({ target: body, shiftKey: true }), body)).toBe(false);
    expect(tabTogglesUi(ev({ target: body, ctrlKey: true }), body)).toBe(false);
    expect(tabTogglesUi(ev({ key: "a", target: body }), body)).toBe(false);
  });

  it("marks <html> before paint from the saved choice, and never throws", () => {
    const run = (stored: string | null, throws = false) => {
      const documentElement = { dataset: {} as Record<string, string> };
      const localStorage = {
        getItem: (k: string) => {
          if (throws) throw new Error("blocked");
          return k === UI_VISIBILITY_KEY ? stored : null;
        },
      };
      new Function("localStorage", "document", UI_VISIBILITY_SCRIPT)(localStorage, {
        documentElement,
      });
      return documentElement.dataset.ui;
    };
    expect(run("hidden")).toBe("hidden");
    expect(run("shown")).toBeUndefined();
    expect(run(null)).toBeUndefined();
    expect(run("hidden", true)).toBeUndefined();
  });

  it("keeps <html> in step with the choice", () => {
    const root = { dataset: {} as DOMStringMap };
    applyUiVisibility(root, "hidden");
    expect(root.dataset.ui).toBe("hidden");
    applyUiVisibility(root, "shown");
    expect(root.dataset.ui).toBeUndefined();
  });

  it("tucks away the rail, options, panels and phone dock, never the top bar", () => {
    const src = readFileSync(join(ROOT, "components/workspace/workspace-shell.tsx"), "utf8");
    expect(src).toMatch(/aria-label="Tools"\s+data-chrome/);
    expect(src).toMatch(/aria-label="Panels"\s+data-chrome/);
    expect(src).toMatch(/data-chrome\s+className="absolute inset-x-2 bottom-/);
    expect(src).not.toMatch(/<header[^>]*data-chrome/);
    const css = readFileSync(join(ROOT, "app/globals.css"), "utf8");
    expect(css).toContain('html[data-ui="hidden"] [data-chrome]');
  });
});
