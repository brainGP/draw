import type { NextConfig } from "next";
import { realtimeOrigin, securityHeaders } from "./lib/security/headers";
import { HTML_LIMITED_BOTS, NOINDEX_PATHS } from "./lib/site/crawl";
import { LOCALE_PATTERN } from "./lib/i18n/config";

// Pages live under /<locale>/… (app/[locale]); unprefixed addresses only redirect (proxy.ts).
const localized = (path: string) => `/:locale(${LOCALE_PATTERN})${path}`;

// Helmet-style security headers, CSP included (lib/security/headers.ts). The realtime
// service (REALTIME_URL, set at build time) is the one other host the page may connect to.
const headerOptions = {
  dev: process.env.NODE_ENV === "development",
  realtime: realtimeOrigin(process.env.REALTIME_URL),
};
const headers = securityHeaders(headerOptions);
// The checkout page (/pay) alone may load Paddle.js and its frame. Listed after the general
// set, so its headers replace the general ones of the same name on that path.
const checkoutHeaders = securityHeaders({ ...headerOptions, checkout: true });

// A separate ignored cache lets isolated local browser checks coexist with the owner's dev server.
// Restrict it to development and a dedicated child directory; production keeps its usual output.
const devDistDir =
  process.env.NODE_ENV === "development" ? process.env.DRAWTOGETHER_DEV_DIST_DIR : undefined;
if (devDistDir && !/^\.next\/[a-z0-9-]+$/.test(devDistDir)) {
  throw new Error("DRAWTOGETHER_DEV_DIST_DIR must name a dedicated .next/<name> directory");
}
const nextConfig: NextConfig = {
  htmlLimitedBots: HTML_LIMITED_BOTS,
  distDir: devDistDir ?? ".next",
  cacheComponents: true,
  partialPrefetching: true,
  poweredByHeader: false,
  // The drawing engine workspace package ships TypeScript source (packages/engine).
  transpilePackages: ["@drawtogether/engine"],
  // Route handlers and SSR otherwise embed separate Yjs copies in one Node process.
  // Its instanceof checks require the same constructors across engine/app boundaries.
  // Native Node resolution shares one cached runtime; browser bundles stay browser-local.
  serverExternalPackages: ["yjs"],
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  // The canvases home moved from /lobby to /canvas: old links and bookmarks keep working.
  // (Unprefixed /canvas then gets the visitor's language from proxy.ts.)
  async redirects() {
    return [
      { source: "/lobby", destination: "/canvas", permanent: true },
      { source: localized("/lobby"), destination: "/:locale/canvas", permanent: true },
    ];
  },
  async headers() {
    return [
      { source: "/:path*", headers },
      { source: "/pay", headers: checkoutHeaders },
      { source: localized("/pay"), headers: checkoutHeaders },
      // Kept out of search results even when a crawler only sees a redirect (lib/site/url.ts),
      // at the old address and in every language.
      ...NOINDEX_PATHS.flatMap((p) => [p, localized(p)]).map((p) => ({
        source: `${p}/:path*`,
        headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }],
      })),
    ];
  },
};

export default nextConfig;
