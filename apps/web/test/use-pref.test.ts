import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Exercise the exact client snapshot/setter callbacks, without a DOM or service setup.
const hook = vi.hoisted(() => ({ subscribe: null as null | ((cb: () => void) => () => void) }));
vi.mock("react", () => ({
  useCallback: (cb: unknown) => cb,
  useSyncExternalStore: (subscribe: typeof hook.subscribe, snapshot: () => unknown) => {
    hook.subscribe = subscribe;
    return snapshot();
  },
}));
import { usePref as preferenceHook } from "@/lib/use-pref";

const values = ["shown", "hidden"] as const;
const pref = () => preferenceHook("ui", "shown", values, "old-ui");
let storage: Map<string, string>;
let events: EventTarget;
beforeEach(() => {
  storage = new Map();
  events = new EventTarget();
  vi.stubGlobal("window", events);
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("safe preference client snapshots", () => {
  it("preserves defaults, valid values, precedence and legacy fallback", () => {
    expect(pref()[0]).toBe("shown");
    storage.set("old-ui", "hidden");
    expect(pref()[0]).toBe("hidden");
    storage.set("ui", "shown");
    expect(pref()[0]).toBe("shown");
    storage.set("ui", "invalid");
    expect(pref()[0]).toBe("shown");
  });
  it("falls back when getItem throws, including reading the legacy key", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("blocked");
      },
    });
    expect(pref()[0]).toBe("shown");
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => {
        if (key === "old-ui") throw new Error("blocked");
        return null;
      },
    });
    expect(pref()[0]).toBe("shown");
  });
  it("never throws from snapshot or setter when the storage property itself is denied", () => {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        throw new Error("SecurityError");
      },
    });
    const [value, set] = pref();
    expect(value).toBe("shown");
    expect(() => set("hidden")).not.toThrow();
  });
  it("ignores failed writes without changing the existing preference or broadcasting success", () => {
    storage.set("ui", "hidden");
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key),
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    });
    const changed = vi.fn();
    events.addEventListener("pref:ui", changed);
    const [value, set] = pref();
    expect(value).toBe("hidden");
    expect(() => set("shown")).not.toThrow();
    expect(changed).not.toHaveBeenCalled();
    expect(pref()[0]).toBe("hidden");
  });
  it("still writes and notifies same-tab/cross-tab subscribers, and removes listeners", () => {
    const [, set] = pref(),
      changed = vi.fn();
    const off = hook.subscribe!(changed);
    set("hidden");
    expect(storage.get("ui")).toBe("hidden");
    expect(changed).toHaveBeenCalledTimes(1);
    events.dispatchEvent(new Event("storage"));
    expect(changed).toHaveBeenCalledTimes(2);
    off();
    events.dispatchEvent(new Event("storage"));
    set("shown");
    expect(changed).toHaveBeenCalledTimes(2);
  });
});
