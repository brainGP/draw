"use client";

import { Languages } from "lucide-react";
import { usePathname } from "next/navigation";
import { Suspense } from "react";
import { useLocale, useMessages } from "@/lib/i18n/client";
import {
  LOCALE_COOKIE,
  LOCALE_COOKIE_MAX_AGE,
  LOCALE_NAMES,
  LOCALES,
  type Locale,
} from "@/lib/i18n/config";
import { format } from "@/lib/i18n/format";
import { switchLocalePath } from "@/lib/i18n/paths";
import { cn } from "@/lib/utils";

/** Remembers the choice, so `/` and old unprefixed links open in this language next time. */
export function rememberLocale(locale: Locale) {
  document.cookie = `${LOCALE_COOKIE}=${locale}; path=/; max-age=${LOCALE_COOKIE_MAX_AGE}; samesite=lax`;
}

/** The languages other than the current one, for switchers. */
export function otherLocales(current: Locale): Locale[] {
  return LOCALES.filter((l) => l !== current);
}

/**
 * Opens this same page (query and #hash kept) in another language. A full page load on
 * purpose: the whole page, its <html lang> and its metadata change language together.
 */
export function goToLocale(locale: Locale) {
  rememberLocale(locale);
  window.location.assign(
    switchLocalePath(window.location.pathname, locale) +
      window.location.search +
      window.location.hash,
  );
}

/**
 * Links to this same page in the other language(s), named in their own language
 * ("Монгол" on English pages, "English" on Mongolian ones). `compact` shows only the language code below
 * the `sm` breakpoint (narrow headers); the full name stays its accessible label.
 */
export function LanguageSwitcher({
  className,
  compact = false,
}: {
  className?: string;
  compact?: boolean;
}) {
  return (
    <Suspense fallback={<Links className={className} compact={compact} path="/" />}>
      <CurrentPageLinks className={className} compact={compact} />
    </Suspense>
  );
}

function CurrentPageLinks({ className, compact }: { className?: string; compact: boolean }) {
  return <Links className={className} compact={compact} path={usePathname()} />;
}

function Links({
  className,
  compact,
  path,
}: {
  className?: string;
  compact: boolean;
  path: string;
}) {
  const locale = useLocale();
  const t = useMessages();
  return (
    <span className={cn("inline-flex items-center gap-1.5", className)}>
      <Languages size={15} aria-hidden className="shrink-0" />
      {otherLocales(locale).map((l) => (
        <a
          key={l}
          href={switchLocalePath(path, l)}
          hrefLang={l}
          lang={l}
          aria-label={format(t.language.switchTo, { language: LOCALE_NAMES[l] })}
          className="font-semibold underline-offset-2 hover:underline"
          data-testid={`switch-locale-${l}`}
          onClick={(e) => {
            e.preventDefault();
            goToLocale(l);
          }}
        >
          {compact ? (
            <>
              <span className="max-sm:hidden">{LOCALE_NAMES[l]}</span>
              <span className="uppercase sm:hidden">{l}</span>
            </>
          ) : (
            LOCALE_NAMES[l]
          )}
        </a>
      ))}
    </span>
  );
}
