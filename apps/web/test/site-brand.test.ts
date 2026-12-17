import { describe, expect, it } from "vitest";
import { SITE_NAME, SITE_ORIGIN, siteUrl } from "@/lib/site/url";
import { SEO_TITLE } from "@/lib/site/seo";
import manifest from "@/app/manifest";

describe("CanvasTogether brand and canonical origin", () => {
  it("uses the new name in search and installed-app metadata", () => {
    expect(SITE_NAME).toBe("CanvasTogether");
    expect(SEO_TITLE).toBe("Draw Online: Free Drawing Canvas · CanvasTogether");
    expect(manifest()).toMatchObject({ name: SITE_NAME, short_name: SITE_NAME });
  });
  it("uses the owned canonical domain on production, even through the old alias", () => {
    expect(
      siteUrl({
        VERCEL_ENV: "production",
        VERCEL_PROJECT_PRODUCTION_URL: "draw-henna-one.vercel.app",
        AUTH_URL: "https://draw-henna-one.vercel.app",
      }).origin,
    ).toBe(SITE_ORIGIN);
    expect(siteUrl({ NODE_ENV: "production" }).origin).toBe("https://canvastogether.com");
  });
  it("preserves isolated local production fixtures and preview deployments", () => {
    expect(siteUrl({ NODE_ENV: "production", AUTH_URL: "http://localhost:3211/path" }).origin).toBe(
      "http://localhost:3211",
    );
    expect(
      siteUrl({ VERCEL_ENV: "preview", VERCEL_URL: "canvastogether-preview.vercel.app" }).origin,
    ).toBe("https://canvastogether-preview.vercel.app");
    expect(siteUrl({}).origin).toBe("http://localhost:3000");
  });
  it("ignores invalid and non-http auth origins in local metadata", () => {
    for (const AUTH_URL of ["invalid", "javascript:alert(1)", "ftp://example.com"]) {
      expect(siteUrl({ AUTH_URL }).origin).toBe("http://localhost:3000");
    }
  });
});
