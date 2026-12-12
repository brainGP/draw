/**
 * The site's public address, for canonical links, sitemaps and link previews.
 * On Vercel: the production domain (VERCEL_PROJECT_PRODUCTION_URL), else the deployment's
 * own URL; elsewhere AUTH_URL; locally http://localhost:3000. Never includes a path.
 */
export function siteUrl(env: Record<string, string | undefined> = process.env): URL {
  const host = env.VERCEL_PROJECT_PRODUCTION_URL || env.VERCEL_URL;
  if (host) return new URL(`https://${host}`);
  if (env.AUTH_URL) {
    try {
      return new URL(new URL(env.AUTH_URL).origin);
    } catch {
      /* fall through */
    }
  }
  return new URL("http://localhost:3000");
}

export const SITE_NAME = "DrawTogether";
export const SITE_DESCRIPTION =
  "Draw with friends in your browser, live. Share a code and paint on one canvas, side by side, or in a timed relay game, with pressure-sensitive brushes and layers.";

/** Paths search engines must not crawl: everything behind sign-in, the API, developer pages. */
export const PRIVATE_PATHS = ["/api/", "/lobby", "/canvas/", "/room/", "/settings", "/dev/"];
