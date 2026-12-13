/** When the privacy policy, terms and deletion instructions last changed (shown on the pages). */
export const LEGAL_UPDATED = "December 13, 2026";

/** The public legal pages, for footers and the sitemap. */
export const LEGAL_LINKS = [
  { href: "/privacy", label: "Privacy" },
  { href: "/terms", label: "Terms" },
  // { href: "/data-deletion", label: "Delete your data" },
] as const;

/**
 * The address people can write to about their data, from CONTACT_EMAIL. Optional: without
 * it the pages point to the in-app tools only. It's a public address, not a secret.
 */
export function contactEmail(env: Record<string, string | undefined> = process.env): string | null {
  const v = env.CONTACT_EMAIL?.trim();
  return v && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? v : null;
}
