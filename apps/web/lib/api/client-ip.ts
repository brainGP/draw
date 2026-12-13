/**
 * The caller's IP address, for per-IP rate limits. On Vercel `x-forwarded-for` is set by
 * the platform (the first entry is the client); `x-real-ip` covers common reverse proxies.
 * Self-hosted, put a proxy in front that overwrites these headers, or a client could pick
 * its own address and dodge the per-IP limits. Used for counting only, never for access.
 */
export function clientIp(h: Pick<Headers, "get">): string {
  const forwarded = h.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || h.get("x-real-ip")?.trim() || "unknown";
}
