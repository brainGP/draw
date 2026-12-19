import { INTL_LOCALES, type Locale } from "@/lib/i18n/config";

const RTF = new Map<Locale, Intl.RelativeTimeFormat>();
function rtfFor(locale: Locale) {
  let rtf = RTF.get(locale);
  if (!rtf) {
    rtf = new Intl.RelativeTimeFormat(INTL_LOCALES[locale], { numeric: "auto" });
    RTF.set(locale, rtf);
  }
  return rtf;
}
const STEPS: [Intl.RelativeTimeFormatUnit, number][] = [
  ["year", 365 * 24 * 3600],
  ["month", 30 * 24 * 3600],
  ["week", 7 * 24 * 3600],
  ["day", 24 * 3600],
  ["hour", 3600],
  ["minute", 60],
];

/** "just now", "5 minutes ago", "yesterday", "3 weeks ago". */
export function timeAgo(
  iso: string,
  now = Date.now(),
  locale: Locale = "en",
  justNow = "just now",
): string {
  const rtf = rtfFor(locale);
  const seconds = Math.round((new Date(iso).getTime() - now) / 1000);
  if (Math.abs(seconds) < 45) return justNow;
  for (const [unit, size] of STEPS) {
    if (Math.abs(seconds) >= size) return rtf.format(Math.round(seconds / size), unit);
  }
  return rtf.format(Math.round(seconds / 60), "minute");
}

export function formatDate(iso: string, locale: Locale = "en"): string {
  return new Intl.DateTimeFormat(INTL_LOCALES[locale], { dateStyle: "medium" }).format(
    new Date(iso),
  );
}

export function formatDimensions(w: number, h: number): string {
  return `${w} × ${h}`;
}
