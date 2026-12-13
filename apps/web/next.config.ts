import type { NextConfig } from "next";
import { securityHeaders } from "./lib/security/headers";

// Helmet-style security headers, CSP included (lib/security/headers.ts).
const headers = securityHeaders({ dev: process.env.NODE_ENV === "development" });

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  poweredByHeader: false,
  // The drawing engine workspace package ships TypeScript source (packages/engine).
  transpilePackages: ["@drawtogether/engine"],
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
