import type { MetadataRoute } from "next";
import { LEGAL_LINKS } from "@/lib/site/legal";
import { siteUrl } from "@/lib/site/url";

/** When the landing page last changed meaningfully (tells crawlers to come back). */
const SITE_UPDATED = new Date("2026-12-19");

export default function sitemap(): MetadataRoute.Sitemap {
  const base = siteUrl();
  return [
    {
      url: new URL("/", base).toString(),
      lastModified: SITE_UPDATED,
      changeFrequency: "weekly",
      priority: 1,
    },
    { url: new URL("/draw-together", base).toString(), changeFrequency: "monthly", priority: 0.8 },
    { url: new URL("/data-deletion", base).toString(), changeFrequency: "yearly", priority: 0.2 },
    ...LEGAL_LINKS.map((l) => ({
      url: new URL(l.href, base).toString(),
      changeFrequency: "yearly" as const,
      priority: 0.2,
    })),
  ];
}
