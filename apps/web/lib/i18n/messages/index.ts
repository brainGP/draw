import type { Locale } from "../config";
import { withFallback, type Dictionary } from "./define";
import { en, type Messages } from "./en";
import { ko } from "./ko";
import { mn } from "./mn";

export type { Dictionary, Messages };

/**
 * Each language's own translation file, as written (tests check which strings each one has).
 * Adding a language to lib/i18n/config.ts makes the type check ask for its line here.
 */
export const DICTIONARIES: Record<Locale, Dictionary> = { en, mn, ko };

/**
 * Every language's strings, with English filling any string a translation doesn't have yet.
 * Server Components read them through getMessages(), Client Components through useMessages().
 */
export const MESSAGES = Object.fromEntries(
  Object.entries(DICTIONARIES).map(([locale, dictionary]) => [
    locale,
    withFallback(en, dictionary),
  ]),
) as Record<Locale, Messages>;
