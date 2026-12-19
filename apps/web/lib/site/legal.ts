/** When the privacy policy, terms, refund policy and deletion instructions last changed. */
export const LEGAL_UPDATED = "December 18, 2026";

/**
 * Who runs CanvasTogether and sells Pro, as the terms, privacy policy and refund policy name
 * them. Paddle's domain review checks that the terms name the seller exactly as registered
 * with Paddle (a company, or a sole trader's own legal name).
 *
 * Owner-supplied public identity/address (2026-12-18). Confirm exact merchant identity
 * against Paddle onboarding before enabling paid sales.
 */
export const LEGAL_ENTITY = {
  /** The legal name registered with Paddle. */
  name: "Bat-Orgil",
  /** Registered or postal address, one line. */
  address: "Khan-Uul district, 17th comittee, Ulaanbaatar city 17001, Mongolia",
  /** The country whose law governs the terms, e.g. "Mongolia". */
  governingLaw: "Mongolia",
} as const;

/**
 * The legal pages linked in footers and listed in the sitemap. /data-deletion still exists
 * (the URL given to Facebook and Apple, linked from the privacy policy and terms), it's just
 * not in these lists. `key` names the link's text in lib/i18n/messages (legalLinks).
 */
export const LEGAL_LINKS = [
  { href: "/privacy", key: "privacy", label: "Privacy" },
  { href: "/terms", key: "terms", label: "Terms" },
  { href: "/refund", key: "refund", label: "Refunds" },
] as const;

/** Paddle's own pages for buyers (Paddle sells Pro as merchant of record). */
export const PADDLE_LINKS = {
  buyerTerms: "https://www.paddle.com/legal/buyer-terms",
  privacy: "https://www.paddle.com/legal/privacy",
  /** Paddle's order support: receipts, refunds and payment questions. */
  support: "https://paddle.net",
} as const;

/**
 * The address people can write to about their data, from CONTACT_EMAIL. Optional: without
 * it the pages point to the in-app tools only. It's a public address, not a secret.
 */
export function contactEmail(env: Record<string, string | undefined> = process.env): string | null {
  const v = env.CONTACT_EMAIL?.trim();
  return v && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? v : null;
}

/** Release gate: do not guess the owner's legal identity or ship bracketed draft values. */
export function assertLegalEntity(entity: Record<string, string> = LEGAL_ENTITY): void {
  for (const field of ["name", "address", "governingLaw"]) {
    const value = entity[field];
    if (!value?.trim() || /\[|\]|\b(?:TODO|TBD|PLACEHOLDER)\b/i.test(value)) {
      throw new Error(
        `Legal identity incomplete: fill LEGAL_ENTITY.${field} before a production build.`,
      );
    }
  }
}
