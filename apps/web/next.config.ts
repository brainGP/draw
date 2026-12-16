import type { NextConfig } from "next";
import { realtimeOrigin, securityHeaders } from "./lib/security/headers";

// Helmet-style security headers, CSP included (lib/security/headers.ts). The realtime
// service (REALTIME_URL, set at build time) is the one other host the page may connect to.
const headers = securityHeaders({
  dev: process.env.NODE_ENV === "development",
  realtime: realtimeOrigin(process.env.REALTIME_URL),
});

const nextConfig: NextConfig = {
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
  async redirects() {
    return [{ source: "/lobby", destination: "/canvas", permanent: true }];
  },
  async headers() {
    return [{ source: "/:path*", headers }];
  },
};

export default nextConfig;
