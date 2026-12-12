/**
 * Paths that require a signed-in user. Shared by proxy.ts and tests. `/room/CODE` isn't
 * here: signed out, it shows an invite card (so link previews work) and checks the session
 * itself before showing anything about the room.
 */
// "/lobby" is the old address of /canvas (next.config redirects it); kept protected.
export const PROTECTED_PREFIXES = ["/canvas", "/settings", "/lobby"] as const;

/** Cookie names Auth.js uses for the session token (HTTPS and plain-HTTP dev). */
export const SESSION_COOKIES = ["__Secure-authjs.session-token", "authjs.session-token"] as const;

export function isProtectedPath(pathname: string): boolean {
  return PROTECTED_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

/**
 * Only same-origin relative paths are allowed as post-login destinations,
 * which prevents open redirects (`//evil.com`, `https://…`, `/\evil.com`).
 */
export function safeCallbackPath(value: string | null | undefined, fallback = "/canvas"): string {
  if (!value || typeof value !== "string") return fallback;
  if (!value.startsWith("/") || value.startsWith("//") || value.startsWith("/\\")) return fallback;
  if (/[\u0000-\u001f]/.test(value)) return fallback;
  return value;
}
