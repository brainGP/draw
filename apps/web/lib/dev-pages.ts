import "server-only";

/**
 * Developer-only pages (capability probe now; perf harness in M7) exist in development,
 * and in a production build only when DRAWTOGETHER_DEV_PAGES=1 is set at runtime (used by the
 * E2E server). Everywhere else they 404: `proxy.ts` returns the 404 status before rendering, and
 * the page checks again.
 */
export function devPagesEnabled(): boolean {
  return process.env.NODE_ENV !== "production" || process.env.DRAWTOGETHER_DEV_PAGES === "1";
}
