import { describe, expect, it } from "vitest";
import robots from "@/app/robots";
import sitemap from "@/app/sitemap";
import { NOINDEX_PATHS } from "@/lib/site/crawl";
import { publicPageMetadata, SHARE_IMAGE } from "@/lib/site/page-metadata";
import nextConfig from "../next.config";

describe("search metadata", () => {
  it("gives a public page its own canonical URL and matching share cards", () => {
    const m = publicPageMetadata({ title: "Terms of service", description: "d", path: "/terms" });
    expect(m.title).toBe("Terms of service");
    expect(m.alternates?.canonical).toBe("/terms");
    expect(m.openGraph).toMatchObject({
      url: "/terms",
      title: "Terms of service · CanvasTogether",
      description: "d",
      images: [SHARE_IMAGE],
    });
    expect(m.twitter).toMatchObject({
      card: "summary_large_image",
      title: "Terms of service · CanvasTogether",
      images: [SHARE_IMAGE.url],
    });
  });

  it("keeps the home page's full title", () => {
    const m = publicPageMetadata({
      title: "Home title",
      description: "d",
      path: "/",
      absoluteTitle: true,
    });
    expect(m.title).toEqual({ absolute: "Home title" });
    expect(m.openGraph?.title).toBe("Home title");
  });

  it("lets crawlers fetch noindex pages so they can see the noindex", () => {
    const rules = robots().rules;
    const disallow = [rules].flat().flatMap((r) => [r.disallow ?? []].flat());
    expect(disallow).toEqual(expect.arrayContaining(["/api/", "/dev/"]));
    for (const p of NOINDEX_PATHS)
      expect(
        disallow.some((d) => d.startsWith(p)),
        p,
      ).toBe(false);
    expect(robots().sitemap).toMatch(/\/sitemap\.xml$/);
  });

  it("sends X-Robots-Tag noindex on signed-in pages, invitations, sign-in and checkout", async () => {
    const all = await nextConfig.headers!();
    for (const p of NOINDEX_PATHS) {
      const entry = all.find((h) => h.source === `${p}/:path*`);
      expect(entry?.headers, p).toContainEqual({ key: "X-Robots-Tag", value: "noindex, nofollow" });
    }
  });

  it("lists no noindex page in the sitemap", () => {
    const paths = sitemap().map((e) => new URL(e.url).pathname);
    expect(paths).toContain("/");
    for (const p of NOINDEX_PATHS)
      expect(
        paths.some((q) => q === p || q.startsWith(`${p}/`)),
        p,
      ).toBe(false);
  });
});
