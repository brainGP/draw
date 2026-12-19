import { DEFAULT_LOCALE, isLocale, LOCALES, type Locale } from "./config";

/** First path segments that are never language-prefixed: API, link previews, Next internals. */
const UNPREFIXED = new Set(["api", "og", "_next", "__nextjs", "_vercel", ".well-known"]);

function splitHref(href: string): [path: string, rest: string] {
  const i = href.search(/[?#]/);
  return i === -1 ? [href, ""] : [href.slice(0, i), href.slice(i)];
}

/** True for paths that are served without a language prefix (API, files, internals). */
export function isUnprefixedPath(path: string): boolean {
  const first = path.split("/")[1] ?? "";
  if (UNPREFIXED.has(first)) return true;
  const last = path.slice(path.lastIndexOf("/") + 1);
  return last.includes("."); // a file: /sitemap.xml, /icon.svg, /manifest.webmanifest
}

/**
 * The language of a pathname and the path without it.
 * `/mn/canvas` → { locale: "mn", path: "/canvas" }; `/canvas` → { locale: null, path: "/canvas" }.
 */
export function splitLocale(pathname: string): { locale: Locale | null; path: string } {
  const first = pathname.split("/")[1] ?? "";
  if (!isLocale(first)) return { locale: null, path: pathname };
  const path = pathname.slice(first.length + 1);
  return { locale: first, path: path === "" ? "/" : path };
}

/**
 * An internal link in the given language. External links, hashes, the API and files pass
 * through unchanged, and a link that already names a language keeps it.
 * `localizePath("/canvas?view=trash", "mn")` → `/mn/canvas?view=trash`.
 */
export function localizePath(href: string, locale: Locale): string {
  if (!href.startsWith("/") || href.startsWith("//") || href.startsWith("/\\")) return href;
  const [path, rest] = splitHref(href);
  if (isUnprefixedPath(path) || splitLocale(path).locale) return href;
  return `/${locale}${path === "/" ? "" : path}${rest}`;
}

/** The same page in another language (for the language switcher). */
export function switchLocalePath(href: string, locale: Locale): string {
  const [path, rest] = splitHref(href);
  return localizePath(splitLocale(path).path + rest, locale);
}

/** Every language's address for one page, for hreflang links and the sitemap. */
export function localeAlternates(path: string): Record<Locale | "x-default", string> {
  const out = {} as Record<Locale | "x-default", string>;
  for (const l of LOCALES) out[l] = localizePath(path, l);
  out["x-default"] = localizePath(path, DEFAULT_LOCALE);
  return out;
}
