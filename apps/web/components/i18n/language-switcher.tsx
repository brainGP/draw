"use client";

import { Check, ChevronDown, Languages } from "lucide-react";
import { DropdownMenu } from "radix-ui";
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
import { menuClasses } from "@/components/ui/menu";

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
 * The language choice. `compact` (narrow headers) is a small menu: the current language's
 * code with a chevron, opening every language by its own name, so it stays one button however
 * many languages there are. Otherwise, links to this page in the other languages, each named
 * in its own language ("Монгол", "한국어" on English pages).
 */
export function LanguageSwitcher({
  className,
  compact = false,
}: {
  className?: string;
  compact?: boolean;
}) {
  const Choice = compact ? Menu : Links;
  return (
    <Suspense fallback={<Choice className={className} path="/" />}>
      <CurrentPage className={className} compact={compact} />
    </Suspense>
  );
}

function CurrentPage({ className, compact }: { className?: string; compact: boolean }) {
  const path = usePathname();
  return compact ? (
    <Menu className={className} path={path} />
  ) : (
    <Links className={className} path={path} />
  );
}

function Menu({ className, path }: { className?: string; path: string }) {
  const locale = useLocale();
  const t = useMessages();
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger
        aria-label={t.language.label}
        data-testid="language-menu"
        className={cn(
          "inline-flex h-11 items-center gap-1.5 rounded-full px-2.5 font-semibold transition-colors outline-none hover:bg-elev focus-visible:outline-2 focus-visible:outline-midnight data-[state=open]:bg-elev",
          className,
        )}
      >
        <Languages size={15} aria-hidden className="shrink-0" />
        <span className="uppercase">{locale}</span>
        <ChevronDown size={14} aria-hidden className="shrink-0" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="end" sideOffset={6} className={menuClasses.content}>
          <DropdownMenu.Label className={menuClasses.label}>{t.language.label}</DropdownMenu.Label>
          {LOCALES.map((l) => (
            <DropdownMenu.Item key={l} asChild className={menuClasses.item}>
              <a
                href={switchLocalePath(path, l)}
                hrefLang={l}
                lang={l}
                aria-current={l === locale ? "true" : undefined}
                data-testid={`switch-locale-${l}`}
                onClick={(e) => {
                  e.preventDefault();
                  if (l !== locale) goToLocale(l);
                }}
              >
                <span className="flex-1">{LOCALE_NAMES[l]}</span>
                {l === locale && <Check size={15} aria-hidden />}
              </a>
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

/**
 * Every language as one segmented control, the current one filled in: for settings, where
 * the choice should look like a control, not a row of words. Each option is a real link to
 * this page in that language, so it also works before the page's script has loaded.
 */
export function LanguagePicker({ className }: { className?: string }) {
  return (
    <Suspense fallback={<Segments className={className} path="/" />}>
      <CurrentSegments className={className} />
    </Suspense>
  );
}

function CurrentSegments({ className }: { className?: string }) {
  return <Segments className={className} path={usePathname()} />;
}

function Segments({ className, path }: { className?: string; path: string }) {
  const locale = useLocale();
  const t = useMessages();
  return (
    <nav
      aria-label={t.language.label}
      className={cn("flex w-full rounded-full bg-elev p-1 sm:inline-flex sm:w-auto", className)}
      data-testid="language-picker"
    >
      {LOCALES.map((l) => {
        const current = l === locale;
        return (
          <a
            key={l}
            href={switchLocalePath(path, l)}
            hrefLang={l}
            lang={l}
            aria-current={current ? "true" : undefined}
            data-testid={`pick-locale-${l}`}
            onClick={(e) => {
              e.preventDefault();
              if (!current) goToLocale(l);
            }}
            className={cn(
              "flex h-10 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-full px-3 text-sm font-semibold whitespace-nowrap transition-colors outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-midnight sm:flex-none sm:px-4",
              current ? "bg-midnight text-paper" : "text-dim hover:bg-paper hover:text-fg",
            )}
          >
            {current && <Check size={14} aria-hidden className="shrink-0 max-sm:hidden" />}
            {LOCALE_NAMES[l]}
          </a>
        );
      })}
    </nav>
  );
}

function Links({ className, path }: { className?: string; path: string }) {
  const locale = useLocale();
  const t = useMessages();
  return (
    <span className={cn("inline-flex flex-wrap items-center gap-x-3 gap-y-1", className)}>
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
          {LOCALE_NAMES[l]}
        </a>
      ))}
    </span>
  );
}
