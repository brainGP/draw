import type { Metadata } from "next";
import { DEFAULT_LOCALE, LOCALES, OG_LOCALES, type Locale } from "@/lib/i18n/config";
import { localeAlternates, localizePath } from "@/lib/i18n/paths";
import { SITE_NAME } from "./url";

/** The site's default share image (app/opengraph-image.tsx), named explicitly on every public page. */
export const SHARE_IMAGE = {
  url: "/opengraph-image",
  width: 1200,
  height: 630,
  alt: "CanvasTogether: draw online, together",
} as const;

type PublicPage = {
  /** The page's own words; the layout adds " · CanvasTogether" unless `absoluteTitle` is set. */
  title: string;
  description: string;
  /** The page's path without a language, e.g. "/terms"; resolved against metadataBase. */
  path: `/${string}`;
  /** Use `title` as is (the home page's title already names the site). */
  absoluteTitle?: boolean;
  /** The language this copy of the page is in (default English). */
  locale?: Locale;
  /**
   * The page exists in English only (the legal pages: a translation needs legal review).
   * Every language's copy then names the English page as canonical, with no alternates.
   */
  englishOnly?: boolean;
};

/**
 * Metadata for a public, indexable page: its own canonical URL in its language, the same
 * page in every other language (hreflang, plus x-default → English), and Open Graph and X
 * cards that match it. Without this, a page that sets only a title inherits the home page's
 * og:title and og:url, so a shared /terms link previews as the home page.
 */
export function publicPageMetadata({
  title,
  description,
  path,
  absoluteTitle,
  locale = DEFAULT_LOCALE,
  englishOnly = false,
}: PublicPage): Metadata {
  const shareTitle = absoluteTitle ? title : `${title} · ${SITE_NAME}`;
  const lang = englishOnly ? DEFAULT_LOCALE : locale;
  const canonical = localizePath(path, lang);
  return {
    title: absoluteTitle ? { absolute: title } : title,
    description,
    alternates: englishOnly ? { canonical } : { canonical, languages: localeAlternates(path) },
    openGraph: {
      type: "website",
      siteName: SITE_NAME,
      locale: OG_LOCALES[lang],
      ...(englishOnly
        ? {}
        : { alternateLocale: LOCALES.filter((l) => l !== lang).map((l) => OG_LOCALES[l]) }),
      title: shareTitle,
      description,
      url: canonical,
      images: [SHARE_IMAGE],
    },
    twitter: {
      card: "summary_large_image",
      title: shareTitle,
      description,
      images: [SHARE_IMAGE.url],
    },
  };
}
