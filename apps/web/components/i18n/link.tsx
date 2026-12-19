"use client";

import NextLink from "next/link";
import type { ComponentProps } from "react";
import { useLocale } from "@/lib/i18n/client";
import { localizePath } from "@/lib/i18n/paths";

/**
 * next/link that keeps visitors in their language: `<Link href="/canvas">` goes to
 * `/mn/canvas` on Mongolian pages. External links, files and the API pass through.
 */
export default function Link({ href, ...props }: ComponentProps<typeof NextLink>) {
  const locale = useLocale();
  const to =
    typeof href === "string"
      ? localizePath(href, locale)
      : { ...href, pathname: href.pathname ? localizePath(href.pathname, locale) : href.pathname };
  return <NextLink href={to} {...props} />;
}
