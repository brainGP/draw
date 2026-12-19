import { notFound } from "next/navigation";
import { locale as rootLocale } from "next/root-params";
import { isLocale, type Locale } from "./config";
import { MESSAGES, type Messages } from "./messages";

/**
 * The current page's language, from the /[locale] segment. Server Components only
 * (Next's root params aren't available in Server Actions or Route Handlers).
 */
export async function getLocale(): Promise<Locale> {
  const value = await rootLocale();
  if (!isLocale(value)) notFound();
  return value;
}

/** The current page's strings (Server Components). Client Components use `useMessages()`. */
export async function getMessages(): Promise<Messages> {
  return MESSAGES[await getLocale()];
}
