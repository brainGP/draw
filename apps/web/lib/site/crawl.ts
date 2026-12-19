/* No imports: next.config.ts reads this file. */
/**
 * Pages that must stay out of search results. They are NOT blocked in robots.txt: Google
 * can only see a noindex it is allowed to fetch, and a blocked room link that people share
 * publicly can still be listed as a bare address ("Indexed, though blocked by robots.txt").
 * Each sends `X-Robots-Tag: noindex` (next.config.ts), and the pages carry a robots meta tag.
 */
export const NOINDEX_PATHS = ["/canvas", "/lobby", "/room", "/settings", "/login", "/pay"];
