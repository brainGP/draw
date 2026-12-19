"use client";

import { usePathname, useRouter as useNextRouter } from "next/navigation";
import { useMemo } from "react";
import { useLocale } from "./client";
import { localizePath, splitLocale } from "./paths";

/** next/navigation's router, with internal paths sent to the current language. */
export function useRouter() {
  const router = useNextRouter();
  const locale = useLocale();
  return useMemo(
    () => ({
      ...router,
      push: (href: string, options?: Parameters<typeof router.push>[1]) =>
        router.push(localizePath(href, locale), options),
      replace: (href: string, options?: Parameters<typeof router.replace>[1]) =>
        router.replace(localizePath(href, locale), options),
      prefetch: (href: string, options?: Parameters<typeof router.prefetch>[1]) =>
        router.prefetch(localizePath(href, locale), options),
    }),
    [router, locale],
  );
}

/** The current path without its language: `/mn/canvas` → `/canvas` (for "is this page active"). */
export function useRoutePath(): string {
  return splitLocale(usePathname()).path;
}
