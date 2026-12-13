import type { MetadataRoute } from "next";
import { LEGAL_LINKS } from "@/lib/site/legal";
import { siteUrl } from "@/lib/site/url";

export default function sitemap(): MetadataRoute.Sitemap {
  const base = siteUrl();
  return [
    { url: new URL("/", base).toString(), changeFrequency: "weekly", priority: 1 },
    { url: new URL("/login", base).toString(), changeFrequency: "yearly", priority: 0.4 },
    ...LEGAL_LINKS.map((l) => ({
      url: new URL(l.href, base).toString(),
      changeFrequency: "yearly" as const,
      priority: 0.2,
    })),
  ];
}
