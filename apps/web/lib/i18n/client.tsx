"use client";

import { createContext, use, type ReactNode } from "react";
import { DEFAULT_LOCALE, type Locale } from "./config";
import type { Messages } from "./messages";

const I18nContext = createContext<{ locale: Locale; messages: Messages } | null>(null);

/**
 * Gives Client Components the page's language and its strings. Set once in
 * app/[locale]/layout.tsx, so only the current language's strings reach the browser.
 */
export function I18nProvider({
  locale,
  messages,
  children,
}: {
  locale: Locale;
  messages: Messages;
  children: ReactNode;
}) {
  return <I18nContext value={{ locale, messages }}>{children}</I18nContext>;
}

function useI18n() {
  const value = use(I18nContext);
  if (!value) throw new Error("useMessages/useLocale need <I18nProvider> (app/[locale]/layout)");
  return value;
}

export function useLocale(): Locale {
  return use(I18nContext)?.locale ?? DEFAULT_LOCALE;
}

/** The current language's strings, e.g. `const t = useMessages(); t.common.cancel`. */
export function useMessages(): Messages {
  return useI18n().messages;
}

/** Both at once, for helpers that format text: `const copy = useCopy(); f(x, copy)`. */
export type Copy = { locale: Locale; t: Messages };
export function useCopy(): Copy {
  const { locale, messages } = useI18n();
  return { locale, t: messages };
}
