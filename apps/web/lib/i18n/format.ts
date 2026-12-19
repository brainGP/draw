import { INTL_LOCALES, type Locale } from "./config";

export type Plural = { readonly one: string; readonly other: string };
type Vars = Record<string, string | number>;

/** Fills `{name}` placeholders: `format("Hi {name}", { name: "Ada" })`. */
export function format(template: string, vars: Vars = {}): string {
  return template.replace(/\{(\w+)\}/g, (whole, key: string) =>
    key in vars ? String(vars[key]) : whole,
  );
}

/** Picks the singular or plural form for `count` and fills `{count}` (and other vars). */
export function plural(locale: Locale, forms: Plural, count: number, vars: Vars = {}): string {
  const rule = new Intl.PluralRules(INTL_LOCALES[locale]).select(count);
  const template = rule === "one" ? forms.one : forms.other;
  return format(template, {
    count: new Intl.NumberFormat(INTL_LOCALES[locale]).format(count),
    ...vars,
  });
}

/** The `{placeholders}` a string uses, sorted (tests compare them across languages). */
export function placeholders(template: string): string[] {
  return [...new Set([...template.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!))].sort();
}
