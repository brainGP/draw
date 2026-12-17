import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { LEGAL_ENTITY, LEGAL_LINKS, PADDLE_LINKS } from "@/lib/site/legal";

/**
 * The legal pages Paddle's domain review looks for (stage C3, step 3): terms, refund policy
 * and privacy policy, each reachable from the footers and the sitemap (both use LEGAL_LINKS).
 * The browser check of the pages themselves is e2e/legal.spec.ts.
 */
describe("legal pages", () => {
  it("lists privacy, terms and refunds, each with a page", () => {
    expect(LEGAL_LINKS.map((l) => l.href)).toEqual(["/privacy", "/terms", "/refund"]);
    for (const { href } of LEGAL_LINKS) {
      const page = fileURLToPath(new URL(`../app${href}/page.tsx`, import.meta.url));
      expect(existsSync(page), href).toBe(true);
    }
  });

  it("links buyers only to Paddle's own https pages", () => {
    for (const url of Object.values(PADDLE_LINKS)) {
      const u = new URL(url);
      expect(u.protocol, url).toBe("https:");
      expect(u.hostname === "paddle.net" || u.hostname.endsWith(".paddle.com"), url).toBe(true);
    }
  });

  it("names who runs DrawTogether", () => {
    for (const value of Object.values(LEGAL_ENTITY)) expect(value.trim()).not.toBe("");
  });
});
