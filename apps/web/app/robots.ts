import type { MetadataRoute } from "next";
import { PRIVATE_PATHS, siteUrl } from "@/lib/site/url";

/** Search engines may read the public pages only; everything behind sign-in is private. */

export default function robots(): MetadataRoute.Robots {
  const base = siteUrl();
  return {
    rules: [{ userAgent: "*", allow: ["/", "/og/"], disallow: PRIVATE_PATHS }],
    sitemap: new URL("/sitemap.xml", base).toString(),
    host: base.origin,
  };
}
