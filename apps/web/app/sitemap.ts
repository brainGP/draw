import type { MetadataRoute } from "next";
import { DEFAULT_LOCALE, LOCALES } from "@/lib/i18n/config";
import { localeAlternates, localizePath } from "@/lib/i18n/paths";
import { LEGAL_LINKS } from "@/lib/site/legal";
import { siteUrl } from "@/lib/site/url";

/** When the landing page last changed meaningfully (tells crawlers to come back). */
const SITE_UPDATED = new Date("2026-12-19");

/**
 * Public pages in every language, each listing its translations (hreflang). The legal pages
 * are English only, so they're listed once, at /en/….
 */
export default function sitemap(): MetadataRoute.Sitemap {
  const base = siteUrl();
  const abs = (path: string) => new URL(path, base).toString();
  const translated = (
    path: string,
    extra: Omit<MetadataRoute.Sitemap[number], "url" | "alternates">,
  ): MetadataRoute.Sitemap => {
    const languages = Object.fromEntries(
      Object.entries(localeAlternates(path)).map(([l, href]) => [l, abs(href)]),
    );
    return LOCALES.map((l) => ({
      url: abs(localizePath(path, l)),
      alternates: { languages },
      ...extra,
    }));
  };
  return [
    ...translated("/", { lastModified: SITE_UPDATED, changeFrequency: "weekly", priority: 1 }),
    ...translated("/draw-together", { changeFrequency: "monthly", priority: 0.8 }),
    {
      url: abs(localizePath("/data-deletion", DEFAULT_LOCALE)),
      changeFrequency: "yearly",
      priority: 0.2,
    },
    ...LEGAL_LINKS.map((l) => ({
      url: abs(localizePath(l.href, DEFAULT_LOCALE)),
      changeFrequency: "yearly" as const,
      priority: 0.2,
    })),
  ];
}
