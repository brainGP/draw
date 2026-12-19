import type { NextConfig } from "next";
import { securityHeaders } from "../web/lib/security/headers";

const nextConfig: NextConfig = {
  cacheComponents: true,
  partialPrefetching: true,
  poweredByHeader: false,
  // Room moderation reuses apps/web/lib/rooms/service, which bundles the canvas store (engine
  // TypeScript source + Yjs). Same settings as apps/web: one shared Yjs runtime on the server.
  transpilePackages: ["@drawtogether/engine"],
  serverExternalPackages: ["yjs"],
  turbopack: {
    rules: { "*.css": { loaders: ["@tailwindcss/turbopack"], as: "*.css" } },
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          ...securityHeaders({ dev: process.env.NODE_ENV === "development" }),
          { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "Cache-Control", value: "private, no-store" },
        ],
      },
    ];
  },
};
export default nextConfig;
