/**
 * Security headers for every response: what `helmet` sets for an Express app, done the
 * Next.js way (next.config.ts `headers()`). Plain data, no imports, so next.config.ts and
 * the unit tests can both load it.
 */

/** Where profile pictures come from: Google, and Facebook's CDNs. Apple sends none. */
const AVATAR_HOSTS = [
  "https://*.googleusercontent.com",
  "https://*.fbsbx.com",
  "https://*.fbcdn.net",
];
/** Sign-in hands the browser to these consent pages. */
const SIGN_IN_ORIGINS = [
  "https://accounts.google.com",
  "https://www.facebook.com",
  "https://m.facebook.com",
  "https://appleid.apple.com",
];

/**
 * Content-Security-Policy. Scripts may come only from this site. Inline scripts are still
 * allowed: Next.js streams its page data in inline scripts, and the strict alternative (a
 * per-request nonce) would make every page fully dynamic and lose the static shells; see
 * docs/SECURITY_PLAN.md §7.6. Even so, the policy stops loading code from anywhere else,
 * sending data anywhere else (`connect-src 'self'`), plugins, `<base>` hijacking, being
 * framed, and forms posting off-site.
 */
/**
 * The realtime service's origin (REALTIME_URL), the one other host the browser may open a
 * connection to: `wss://` only (plain `ws://` to this machine in development). Anything else,
 * or nothing, adds nothing.
 */
export function realtimeOrigin(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url.trim());
    const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
    if (u.protocol !== "wss:" && !(local && u.protocol === "ws:")) return null;
    return `${u.protocol}//${u.host}`;
  } catch {
    return null;
  }
}

export function contentSecurityPolicy({
  dev = false,
  realtime = null as string | null,
} = {}): string {
  const directives: Record<string, string[]> = {
    "default-src": ["'self'"],
    // Development only: React's dev tools need eval; production never does.
    "script-src": ["'self'", "'unsafe-inline'", ...(dev ? ["'unsafe-eval'"] : [])],
    "style-src": ["'self'", "'unsafe-inline'"],
    "img-src": ["'self'", "blob:", "data:", ...AVATAR_HOSTS],
    "font-src": ["'self'", "data:"],
    // Development only: the hot-reload websocket.
    "connect-src": [
      "'self'",
      "blob:",
      "data:",
      ...(realtime ? [realtime] : []),
      ...(dev ? ["ws:", "wss:"] : []),
    ],
    "worker-src": ["'self'", "blob:"],
    "media-src": ["'self'", "blob:", "data:"],
    "manifest-src": ["'self'"],
    "object-src": ["'none'"],
    "frame-src": ["'none'"],
    "frame-ancestors": ["'none'"],
    "base-uri": ["'self'"],
    "form-action": ["'self'", ...SIGN_IN_ORIGINS],
  };
  return Object.entries(directives)
    .map(([k, v]) => `${k} ${v.join(" ")}`)
    .join("; ");
}

export function securityHeaders({ dev = false, realtime = null as string | null } = {}): {
  key: string;
  value: string;
}[] {
  return [
    { key: "Content-Security-Policy", value: contentSecurityPolicy({ dev, realtime }) },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    // Older browsers' version of frame-ancestors 'none'.
    { key: "X-Frame-Options", value: "DENY" },
    {
      key: "Permissions-Policy",
      // Off until a feature needs it (a future checkout would turn `payment` on for 'self').
      value: "camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()",
    },
    { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
    // Keeps other sites' windows (opened or opening this one) out of this page's process.
    { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
    // Other sites can't embed this site's responses (images, API JSON) in their pages.
    { key: "Cross-Origin-Resource-Policy", value: "same-site" },
    { key: "Origin-Agent-Cluster", value: "?1" },
    { key: "X-DNS-Prefetch-Control", value: "off" },
    { key: "X-Permitted-Cross-Domain-Policies", value: "none" },
  ];
}
