/**
 * Workspace keyboard shortcuts: the actions, their default keys, the person's own
 * customisations (kept in localStorage on this device) and matching key events.
 *
 * A key combo is a normalised string: modifiers in a fixed order, then the key, e.g.
 * "b", "shift+n", "mod+z", "mod+shift+e". `mod` is ⌘ on Apple devices and Ctrl elsewhere.
 * Shift only counts for letters, digits and named keys; for symbols the character already
 * says it ("?" is shift+/ on most layouts), so it's left out.
 *
 * Space (hold to pan) and Escape (cancel) are fixed and can't be reassigned.
 */
export type ShortcutId =
  | "select"
  | "brush"
  | "eraser"
  | "shape"
  | "lasso"
  | "fill"
  | "eyedropper"
  | "hand"
  | "undo"
  | "redo"
  | "swapColors"
  | "sizeDown"
  | "sizeUp"
  | "newLayer"
  | "importImage"
  | "selectAll"
  | "duplicate"
  | "copy"
  | "cut"
  | "paste"
  | "deleteSelection"
  | "deleteLayer"
  | "zoomIn"
  | "zoomOut"
  | "fit"
  | "actualSize"
  | "rotateLeft"
  | "rotateRight"
  | "resetRotation"
  | "export"
  | "shortcuts";

export type ShortcutDef = {
  id: ShortcutId;
  label: string;
  group: "Tools" | "Edit" | "Selection" | "Brush & colour" | "Layers & export" | "View";
  /** Default combos; the first is the one shown. */
  defaults: string[];
};

export const SHORTCUTS: readonly ShortcutDef[] = [
  { id: "select", label: "Select", group: "Tools", defaults: ["v"] },
  { id: "brush", label: "Brush", group: "Tools", defaults: ["b"] },
  { id: "eraser", label: "Eraser", group: "Tools", defaults: ["e"] },
  { id: "shape", label: "Shapes", group: "Tools", defaults: ["u"] },
  { id: "lasso", label: "Lasso fill", group: "Tools", defaults: ["l"] },
  { id: "fill", label: "Paint bucket", group: "Tools", defaults: ["g"] },
  { id: "eyedropper", label: "Eyedropper", group: "Tools", defaults: ["i"] },
  { id: "hand", label: "Move view", group: "Tools", defaults: ["h"] },
  { id: "undo", label: "Undo", group: "Edit", defaults: ["mod+z"] },
  { id: "redo", label: "Redo", group: "Edit", defaults: ["mod+shift+z", "mod+y"] },
  { id: "selectAll", label: "Select all on the layer", group: "Selection", defaults: ["mod+a"] },
  { id: "duplicate", label: "Duplicate selection", group: "Selection", defaults: ["mod+d"] },
  { id: "copy", label: "Copy selection", group: "Selection", defaults: ["mod+c"] },
  { id: "cut", label: "Cut selection", group: "Selection", defaults: ["mod+x"] },
  { id: "paste", label: "Paste", group: "Selection", defaults: ["mod+v"] },
  {
    id: "deleteSelection",
    label: "Delete selection (or the layer picked in Layers)",
    group: "Selection",
    defaults: ["delete", "backspace"],
  },
  { id: "sizeDown", label: "Smaller brush", group: "Brush & colour", defaults: ["["] },
  { id: "sizeUp", label: "Bigger brush", group: "Brush & colour", defaults: ["]"] },
  { id: "swapColors", label: "Swap colours", group: "Brush & colour", defaults: ["x"] },
  { id: "newLayer", label: "New layer", group: "Layers & export", defaults: ["n"] },
  {
    id: "deleteLayer",
    label: "Delete current layer",
    group: "Layers & export",
    defaults: ["mod+delete", "mod+backspace"],
  },
  { id: "importImage", label: "Add an image", group: "Layers & export", defaults: ["shift+i"] },
  { id: "export", label: "Export image", group: "Layers & export", defaults: ["mod+shift+e"] },
  { id: "zoomIn", label: "Zoom in", group: "View", defaults: ["mod+=", "mod++"] },
  { id: "zoomOut", label: "Zoom out", group: "View", defaults: ["mod+-"] },
  { id: "fit", label: "Fit to screen", group: "View", defaults: ["mod+0"] },
  { id: "actualSize", label: "Actual size (100%)", group: "View", defaults: ["mod+1"] },
  // Krita's keys for turning the view (4 and 6 turn, 5 straightens).
  { id: "rotateLeft", label: "Turn view left 15°", group: "View", defaults: ["4"] },
  { id: "rotateRight", label: "Turn view right 15°", group: "View", defaults: ["6"] },
  { id: "resetRotation", label: "Straighten view", group: "View", defaults: ["5"] },
  { id: "shortcuts", label: "Keyboard shortcuts", group: "View", defaults: ["?"] },
];

export const SHORTCUT_BY_ID = Object.fromEntries(SHORTCUTS.map((s) => [s.id, s])) as Record<
  ShortcutId,
  ShortcutDef
>;

/** Keys that can't be assigned: they have fixed jobs or only move focus. */
const RESERVED = new Set([" ", "space", "escape", "tab", "enter"]);
const MODIFIER_KEYS = new Set(["shift", "control", "alt", "meta", "os", "capslock", "fn"]);

/** The combo for a key event, or null for lone modifiers and reserved keys. */
export function comboFromEvent(e: {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}): string | null {
  let key = e.key.toLowerCase();
  if (MODIFIER_KEYS.has(key) || key === "dead" || key === "unidentified") return null;
  if (key === " ") key = "space";
  const symbol = key.length === 1 && !/[a-z0-9]/.test(key);
  const parts: string[] = [];
  if (e.metaKey || e.ctrlKey) parts.push("mod");
  if (e.altKey) parts.push("alt");
  if (e.shiftKey && !symbol) parts.push("shift");
  parts.push(key);
  return parts.join("+");
}

/** Whether a combo may be assigned to an action. */
export function assignable(combo: string): boolean {
  const key = split(combo).pop()!;
  return !RESERVED.has(key);
}

export type Bindings = Record<ShortcutId, string[]>;

export function defaultBindings(): Bindings {
  return Object.fromEntries(SHORTCUTS.map((s) => [s.id, [...s.defaults]])) as Bindings;
}

/** Applies saved overrides ({ id: combo | "" }) to the defaults. Unknown ids are ignored. */
export function applyOverrides(overrides: Partial<Record<string, string>>): Bindings {
  const b = defaultBindings();
  for (const s of SHORTCUTS) {
    const o = overrides[s.id];
    if (typeof o === "string") b[s.id] = o ? [o] : [];
  }
  // A combo taken by an override is removed from every other action's defaults.
  for (const s of SHORTCUTS) {
    const o = overrides[s.id];
    if (!o) continue;
    for (const t of SHORTCUTS) if (t.id !== s.id) b[t.id] = b[t.id].filter((c) => c !== o);
  }
  return b;
}

export function matchShortcut(combo: string | null, bindings: Bindings): ShortcutId | null {
  if (!combo) return null;
  for (const s of SHORTCUTS) if (bindings[s.id].includes(combo)) return s.id;
  return null;
}

/** Which action (other than `except`) already uses `combo`. */
export function usedBy(combo: string, bindings: Bindings, except: ShortcutId): ShortcutId | null {
  for (const s of SHORTCUTS) if (s.id !== except && bindings[s.id].includes(combo)) return s.id;
  return null;
}

const isApple = () =>
  typeof navigator !== "undefined" &&
  /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent);

const ARROWS: Record<string, string> = {
  arrowup: "↑",
  arrowdown: "↓",
  arrowleft: "←",
  arrowright: "→",
};

/** Splits a combo into modifiers and key ("mod++" is mod with the "+" key). */
function split(combo: string): string[] {
  return combo.endsWith("++") ? [...combo.slice(0, -2).split("+"), "+"] : combo.split("+");
}

/** Display parts for a combo, e.g. ["⌘", "⇧", "Z"] or ["Ctrl", "Shift", "Z"]. */
export function comboParts(combo: string, apple = isApple()): string[] {
  const parts = split(combo);
  const key = parts.pop()!;
  const mods = parts.map((p) =>
    p === "mod"
      ? apple
        ? "⌘"
        : "Ctrl"
      : p === "shift"
        ? apple
          ? "⇧"
          : "Shift"
        : apple
          ? "⌥"
          : "Alt",
  );
  const shown =
    key === "space"
      ? "Space"
      : (ARROWS[key] ??
        (key.length === 1 ? key.toUpperCase() : key[0].toUpperCase() + key.slice(1)));
  return [...mods, shown];
}

/** A combo as one compact string, e.g. "⌘Z" or "Ctrl+Z" (for labels and tooltips). */
export function comboText(combo: string, apple = isApple()): string {
  return comboParts(combo, apple).join(apple ? "" : "+");
}

/* ------------------------------------------------------------------ store */

const STORAGE_KEY = "dt-shortcuts-v1";
let overrides: Partial<Record<string, string>> = {};
let bindings: Bindings = defaultBindings();
let loaded = false;
const listeners = new Set<() => void>();

function load() {
  if (loaded || typeof window === "undefined") return;
  loaded = true;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (parsed && typeof parsed === "object") {
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>))
        if (k in SHORTCUT_BY_ID && typeof v === "string" && (v === "" || assignable(v)))
          overrides[k] = v;
    }
  } catch {
    overrides = {};
  }
  bindings = applyOverrides(overrides);
}

function save() {
  bindings = applyOverrides(overrides);
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(overrides));
  } catch {
    /* storage full or blocked: the change still applies for this visit */
  }
  for (const l of listeners) l();
}

/** This device's shortcuts. `useSyncExternalStore(subscribe, get, getDefault)` in React. */
export const shortcutStore = {
  get(): Bindings {
    load();
    return bindings;
  },
  getDefault: (() => {
    const d = defaultBindings();
    return () => d;
  })(),
  subscribe(l: () => void) {
    listeners.add(l);
    return () => listeners.delete(l);
  },
  /** Assigns `combo` to `id` (taking it from any other action); "" clears it. */
  set(id: ShortcutId, combo: string) {
    load();
    for (const [k, v] of Object.entries(overrides)) if (v === combo && k !== id) overrides[k] = "";
    overrides[id] = combo;
    save();
  },
  reset(id?: ShortcutId) {
    load();
    if (id) delete overrides[id];
    else overrides = {};
    save();
  },
  isCustom(id: ShortcutId) {
    load();
    return id in overrides;
  },
};
