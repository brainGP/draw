import type { NextConfig } from "next";

// Baseline security headers. A nonce-based Content-Security-Policy is planned for
// Phase 9 (docs/SECURITY_PLAN.md §7.6); it needs per-request nonces from proxy.ts.
const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
];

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
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
