import type { MetadataRoute } from "next";
import { PRIVATE_PATHS, siteUrl } from "@/lib/site/url";

/**
 * Crawlers may fetch everything but the API and developer pages. Signed-in pages and room
 * invitations stay out of results through noindex (NOINDEX_PATHS), which needs them fetchable.
 */

export default function robots(): MetadataRoute.Robots {
  const base = siteUrl();
  return {
    rules: [{ userAgent: "*", allow: ["/", "/og/"], disallow: PRIVATE_PATHS }],
    sitemap: new URL("/sitemap.xml", base).toString(),
  };
}
