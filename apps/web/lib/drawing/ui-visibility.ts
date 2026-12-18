/**
 * "Hide tools": the drawing screen without its tool rail, tool options, colour and layer
 * panels and phone dock (the top bar stays, with the button that brings them back). Tab
 * does the same on a keyboard. Remembered on this device.
 *
 * The choice lives in localStorage and shows as `data-ui="hidden"` on <html>; CSS hides every
 * element marked `data-chrome` (see globals.css). The attribute is set by a tiny inline
 * script before the first paint (UI_VISIBILITY_SCRIPT in the root layout), so a reload with
 * the tools hidden never flashes them, and React only keeps it in step afterwards.
 */
export const UI_VISIBILITY_KEY = "canvastogether.ui";
export type UiVisibility = "shown" | "hidden";
export const UI_VISIBILITY_VALUES = ["shown", "hidden"] as const satisfies readonly UiVisibility[];

/** Runs before the page paints: reads the choice and marks <html>. Never throws. */
export const UI_VISIBILITY_SCRIPT = `try{if(localStorage.getItem(${JSON.stringify(
  UI_VISIBILITY_KEY,
)})==="hidden")document.documentElement.dataset.ui="hidden"}catch(e){}`;

/** Marks <html> for the CSS (in step with React's copy of the choice). */
export function applyUiVisibility(root: { dataset: DOMStringMap }, v: UiVisibility) {
  if (v === "hidden") root.dataset.ui = "hidden";
  else delete root.dataset.ui;
}

/**
 * Whether a Tab press should hide or show the tools instead of moving focus: only when no
 * control has focus (the page itself or the drawing canvas), with no modifier. Shift+Tab
 * always moves focus, so keyboard users can still reach every control.
 */
export function tabTogglesUi(
  e: {
    key: string;
    shiftKey: boolean;
    metaKey: boolean;
    ctrlKey: boolean;
    altKey: boolean;
    target: unknown;
  },
  body: unknown,
): boolean {
  if (e.key !== "Tab" || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return false;
  const t = e.target as { tagName?: string } | null;
  return t === body || t === null || t?.tagName === "CANVAS";
}
