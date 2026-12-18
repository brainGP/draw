"use client";

import { useCallback, useSyncExternalStore } from "react";

/**
 * A small choice remembered in this browser (localStorage), shared by every component that
 * reads the same key and kept in step across tabs. Values outside `allowed` read as
 * `fallback`. `legacyKey`: an older name of the same setting, read until the new one is set.
 */
export function usePref<T extends string>(
  key: string,
  fallback: T,
  allowed: readonly T[],
  legacyKey?: string,
) {
  const value = useSyncExternalStore(
    (cb) => {
      window.addEventListener("storage", cb);
      window.addEventListener(`pref:${key}`, cb);
      return () => {
        window.removeEventListener("storage", cb);
        window.removeEventListener(`pref:${key}`, cb);
      };
    },
    () => {
      try {
        const v = (localStorage.getItem(key) ??
          (legacyKey ? localStorage.getItem(legacyKey) : null)) as T | null;
        return v && allowed.includes(v) ? v : fallback;
      } catch {
        return fallback; // Includes a throwing localStorage property getter.
      }
    },
    () => fallback,
  );
  const set = useCallback(
    (v: T) => {
      try {
        localStorage.setItem(key, v);
        window.dispatchEvent(new Event(`pref:${key}`));
      } catch {
        // Storage may be denied or full. Leave the previous preference/default intact.
      }
    },
    [key],
  );
  return [value, set] as const;
}
