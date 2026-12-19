import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { REFUND_DAYS } from "@/lib/billing/plans";
import { describe, expect, it } from "vitest";
import { assertLegalEntity, LEGAL_ENTITY, LEGAL_LINKS, PADDLE_LINKS } from "@/lib/site/legal";

/**
 * The legal pages Paddle's domain review looks for (stage C3, step 3): terms, refund policy
 * and privacy policy, each reachable from the footers and the sitemap (both use LEGAL_LINKS).
 * The browser check of the pages themselves is e2e/legal.spec.ts.
 */
describe("legal pages", () => {
  it("lists privacy, terms and refunds, each with a page", () => {
    expect(LEGAL_LINKS.map((l) => l.href)).toEqual(["/privacy", "/terms", "/refund"]);
    for (const { href } of LEGAL_LINKS) {
      const page = fileURLToPath(new URL(`../app/[locale]${href}/page.tsx`, import.meta.url));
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

  it("names who runs CanvasTogether", () => {
    for (const value of Object.values(LEGAL_ENTITY)) expect(value.trim()).not.toBe("");
  });
  it("uses the approved 30-day refund window", () => {
    expect(REFUND_DAYS).toBe(30);
  });

  it("blocks draft, empty and placeholder legal identities at the release boundary", () => {
    for (const field of ["name", "address", "governingLaw"]) {
      for (const invalid of ["", "  ", "[LEGAL BUSINESS NAME]", "TODO", "TBD"]) {
        expect(() =>
          assertLegalEntity({
            name: "Example Trading",
            address: "1 Example Road",
            governingLaw: "Mongolia",
            [field]: invalid,
          }),
        ).toThrow(/Legal identity incomplete/);
      }
    }
    expect(() =>
      assertLegalEntity({
        name: "Example Trading",
        address: "1 Example Road",
        governingLaw: "Mongolia",
      }),
    ).not.toThrow();
    // The current drafts must fail the exact guard that prebuild invokes, not pass as nonempty.
    if (Object.values(LEGAL_ENTITY).some((v) => v.includes("[")))
      expect(() => assertLegalEntity()).toThrow();
  });
  it("accepts the owner-supplied legal identity without disabling the release guard", () => {
    expect(LEGAL_ENTITY.name).toBe("Bat-Orgil");
    expect(LEGAL_ENTITY.address).toContain("17001");
    expect(LEGAL_ENTITY.governingLaw).toBe("Mongolia");
    expect(() => assertLegalEntity()).not.toThrow();
  });
});
