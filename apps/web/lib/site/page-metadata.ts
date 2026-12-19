import type { Metadata } from "next";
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
  /** Site-relative path, e.g. "/terms"; resolved against metadataBase. */
  path: `/${string}`;
  /** Use `title` as is (the home page's title already names the site). */
  absoluteTitle?: boolean;
};

/**
 * Metadata for a public, indexable page: its own canonical URL, and Open Graph and X cards
 * that match it. Without this, a page that sets only a title inherits the home page's
 * og:title and og:url, so a shared /terms link previews as the home page.
 */
export function publicPageMetadata({
  title,
  description,
  path,
  absoluteTitle,
}: PublicPage): Metadata {
  const shareTitle = absoluteTitle ? title : `${title} · ${SITE_NAME}`;
  return {
    title: absoluteTitle ? { absolute: title } : title,
    description,
    alternates: { canonical: path },
    openGraph: {
      type: "website",
      siteName: SITE_NAME,
      locale: "en_US",
      title: shareTitle,
      description,
      url: path,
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
