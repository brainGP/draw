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
 * Paddle's checkout (stage C3, step 3): Paddle.js from Paddle's CDN, and the checkout frame and
 * its requests on paddle.com subdomains. Allowed only on /pay, the one page that loads it
 * (next.config.ts), and that page is only ever reached by a full page load.
 */
const PADDLE_SCRIPT = "https://cdn.paddle.com";
const PADDLE_HOSTS = "https://*.paddle.com";
/** The checkout frames that may ask for Apple Pay / Google Pay (the Payment Request API). */
const PADDLE_CHECKOUT_FRAMES = ['"https://buy.paddle.com"', '"https://sandbox-buy.paddle.com"'];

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
  /** The checkout page: also Paddle.js and Paddle's checkout frame. */
  checkout = false,
} = {}): string {
  const paddle = checkout ? [PADDLE_HOSTS] : [];
  const directives: Record<string, string[]> = {
    "default-src": ["'self'"],
    // Development only: React's dev tools need eval; production never does.
    "script-src": [
      "'self'",
      "'unsafe-inline'",
      ...(dev ? ["'unsafe-eval'"] : []),
      ...(checkout ? [PADDLE_SCRIPT] : []),
    ],
    "style-src": ["'self'", "'unsafe-inline'", ...(checkout ? [PADDLE_SCRIPT] : [])],
    "img-src": ["'self'", "blob:", "data:", ...AVATAR_HOSTS, ...paddle],
    "font-src": ["'self'", "data:", ...paddle],
    // Development only: the hot-reload websocket.
    "connect-src": [
      "'self'",
      "blob:",
      "data:",
      ...(realtime ? [realtime] : []),
      ...(dev ? ["ws:", "wss:"] : []),
      ...paddle,
    ],
    "worker-src": ["'self'", "blob:"],
    "media-src": ["'self'", "blob:", "data:"],
    "manifest-src": ["'self'"],
    "object-src": ["'none'"],
    "frame-src": checkout ? paddle : ["'none'"],
    "frame-ancestors": ["'none'"],
    "base-uri": ["'self'"],
    "form-action": ["'self'", ...SIGN_IN_ORIGINS],
  };
  return Object.entries(directives)
    .map(([k, v]) => `${k} ${v.join(" ")}`)
    .join("; ");
}

export function securityHeaders({
  dev = false,
  realtime = null as string | null,
  /** The checkout page's set (/pay): Paddle allowed, payment sheets for its frame, popups. */
  checkout = false,
} = {}): {
  key: string;
  value: string;
}[] {
  const payment = checkout ? `payment=(self ${PADDLE_CHECKOUT_FRAMES.join(" ")})` : "payment=()";
  return [
    { key: "Content-Security-Policy", value: contentSecurityPolicy({ dev, realtime, checkout }) },
    { key: "X-Content-Type-Options", value: "nosniff" },
    { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
    // Older browsers' version of frame-ancestors 'none'.
    { key: "X-Frame-Options", value: "DENY" },
    {
      key: "Permissions-Policy",
      // Off until a feature needs it; the checkout page lets Paddle's frame ask for payment.
      value: `camera=(), microphone=(), geolocation=(), ${payment}, usb=(), browsing-topics=()`,
    },
    { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
    // Keeps other sites' windows (opened or opening this one) out of this page's process. The
    // checkout keeps the windows it opens (a bank's check, PayPal) able to answer it.
    {
      key: "Cross-Origin-Opener-Policy",
      value: checkout ? "same-origin-allow-popups" : "same-origin",
    },
    // Other sites can't embed this site's responses (images, API JSON) in their pages.
    { key: "Cross-Origin-Resource-Policy", value: "same-site" },
    { key: "Origin-Agent-Cluster", value: "?1" },
    { key: "X-DNS-Prefetch-Control", value: "off" },
    { key: "X-Permitted-Cross-Domain-Policies", value: "none" },
  ];
}
