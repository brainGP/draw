/* No imports: next.config.ts and proxy.ts read this file. */
/**
 * The site's languages, in one place. Every page lives under /<locale>/… (app/[locale]); the
 * API, link previews (/og) and metadata files (sitemap, robots, icons) stay unprefixed.
 *
 * To add a language (say Japanese), see docs/I18N.md. In short:
 *   1. Add one entry below: `ja: { name: "日本語", intl: "ja-JP", og: "ja_JP", complete: false }`.
 *   2. Add lib/i18n/messages/ja.ts (`export const ja = defineMessages({ … })`). Any string
 *      it leaves out shows in English until it's translated.
 *   3. The type check then asks for its line in messages/index.ts.
 * Routing, the proxy's redirects, the switcher, hreflang, the sitemap and `<html lang>` all
 * follow this list; nothing else names a language.
 */
type LocaleInfo = {
  /** The language's name in that language, for the switcher. */
  name: string;
  /** Intl locale for dates and numbers. */
  intl: string;
  /** Open Graph locale tag for link previews. */
  og: string;
  /**
   * Every string translated: tests fail on a missing one. Keep `false` while a new language
   * is being translated (missing strings fall back to English), then switch it on.
   */
  complete: boolean;
};

export const LOCALE_REGISTRY = {
  en: { name: "English", intl: "en-US", og: "en_US", complete: true },
  mn: { name: "Монгол", intl: "mn-MN", og: "mn_MN", complete: true },
  ko: { name: "한국어", intl: "ko-KR", og: "ko_KR", complete: true },
  // ja: { name: "日本語", intl: "ja-JP", og: "ja_JP", complete: false },
} as const satisfies Record<string, LocaleInfo>;

export type Locale = keyof typeof LOCALE_REGISTRY;
/** All languages, in the switcher's order. */
export const LOCALES = Object.keys(LOCALE_REGISTRY) as Locale[];
/** The source language: every other language falls back to its strings. */
export const DEFAULT_LOCALE: Locale = "en";

/** Remembers the visitor's language between visits (set by the proxy and the switcher). */
export const LOCALE_COOKIE = "NEXT_LOCALE";
export const LOCALE_COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

function pick<K extends keyof LocaleInfo>(key: K): Record<Locale, LocaleInfo[K]> {
  const out = {} as Record<Locale, LocaleInfo[K]>;
  for (const l of LOCALES) out[l] = (LOCALE_REGISTRY[l] as LocaleInfo)[key];
  return out;
}

/** Each language's name in that language, for the switcher. */
export const LOCALE_NAMES = pick("name");
/** Open Graph locale tags (link previews). */
export const OG_LOCALES = pick("og");
/** Intl formatting locale (dates, numbers). */
export const INTL_LOCALES = pick("intl");
/** Languages whose every string is translated (tests hold them to it). */
export const COMPLETE_LOCALES = LOCALES.filter((l) => pick("complete")[l]);

/** A regex alternation of the languages, for route patterns: "en|mn|ko". */
export const LOCALE_PATTERN = LOCALES.join("|");

export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && Object.hasOwn(LOCALE_REGISTRY, value);
}
