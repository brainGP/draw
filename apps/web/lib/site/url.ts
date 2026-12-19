import { LOCALES } from "@/lib/i18n/config";

/**
 * The site's public address, for canonical links, sitemaps and link previews.
 * Production uses the canonical public brand domain, even on a legacy Vercel alias.
 * Preview deployments and isolated local fixtures keep their own origins. Never includes a path.
 */
export const SITE_ORIGIN = "https://canvastogether.com";

export function siteUrl(env: Record<string, string | undefined> = process.env): URL {
  if (env.VERCEL_ENV === "production") return new URL(SITE_ORIGIN);
  if (env.VERCEL_ENV === "preview" && env.VERCEL_URL) return new URL(`https://${env.VERCEL_URL}`);
  // Keep isolated local production builds/browser fixtures on their own origin.
  let auth: URL | null = null;
  try {
    if (env.AUTH_URL) {
      const candidate = new URL(env.AUTH_URL);
      if (["http:", "https:"].includes(candidate.protocol)) auth = candidate;
    }
  } catch {
    /* fall back below */
  }
  if (auth && ["localhost", "127.0.0.1", "[::1]"].includes(auth.hostname))
    return new URL(auth.origin);
  if (env.NODE_ENV === "production" || env.VERCEL_PROJECT_PRODUCTION_URL)
    return new URL(SITE_ORIGIN);
  if (auth) return new URL(auth.origin);
  if (env.VERCEL_URL) return new URL(`https://${env.VERCEL_URL}`);
  return new URL("http://localhost:3000");
}

export const SITE_NAME = "CanvasTogether";
export { SEO_DESCRIPTION as SITE_DESCRIPTION } from "./seo";

/**
 * Paths crawlers have no reason to fetch at all: the API and developer pages (in every
 * language too: /en/dev/…).
 */
export const PRIVATE_PATHS = ["/api/", "/dev/", ...LOCALES.map((l) => `/${l}/dev/`)];
