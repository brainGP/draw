import type { Messages } from "./en";

/**
 * A translation: the same shape as English (lib/i18n/messages/en.ts), every part optional.
 * Keys English doesn't have fail the type check; strings left out fall back to English.
 * Lists (FAQ, steps, banner lines) are taken whole: translate the list or leave it out.
 */
export type Dictionary = DeepPartial<Messages>;

type DeepPartial<T> = T extends readonly unknown[]
  ? T
  : T extends object
    ? { [K in keyof T]?: DeepPartial<T[K]> }
    : T;

/** Declares a translation file: `export const ko = defineMessages({ common: { … } })`. */
export function defineMessages<const D extends Dictionary>(dictionary: D): D {
  return dictionary;
}

/** English with a translation laid over it: what a page in that language reads. */
export function withFallback(base: Messages, dictionary: Dictionary): Messages {
  return merge(base, dictionary) as Messages;
}

function merge(base: unknown, over: unknown): unknown {
  if (over === undefined) return base;
  if (
    typeof base !== "object" ||
    base === null ||
    Array.isArray(base) ||
    typeof over !== "object" ||
    over === null ||
    Array.isArray(over)
  )
    return over;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [key, value] of Object.entries(over)) out[key] = merge(out[key], value);
  return out;
}
