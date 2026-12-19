/**
 * What people are told when a canvas can't be added: shared by the server's errors and the
 * pages, so both say the same thing. Pure (no I/O); safe in the browser. Pages pass their
 * language's strings; the server's API errors use English (the default).
 *
 * After a downgrade someone can have more canvases than their plan allows. Everything they
 * have stays; only adding one (new, duplicate, or restored from "Recently deleted") needs a
 * free slot, so the advice names how many to delete instead of a flat "delete one".
 */
import type { Locale } from "@/lib/i18n/config";
import { format, plural } from "@/lib/i18n/format";
import { en, type Messages } from "@/lib/i18n/messages/en";

type Copy = { locale: Locale; t: Messages };
const ENGLISH: Copy = { locale: "en", t: en };

/** Canvases to delete before one more fits (at least 1). */
export function canvasesToFree(used: number, limit: number): number {
  return Math.max(1, used - limit + 1);
}

/** Why "New canvas" is unavailable, or null when there is room. */
export function canvasLimitHint(
  used: number,
  limit: number,
  { locale, t }: Copy = ENGLISH,
): string | null {
  if (used < limit) return null;
  if (used === limit) return format(t.quota.atLimit, { limit });
  const toFree = plural(locale, t.quota.canvases, canvasesToFree(used, limit));
  return format(t.quota.overLimit, { used, limit, toFree });
}

/**
 * Why a canvas can't come back from "Recently deleted" yet. `keptUntil` is the formatted day
 * it stays in the bin until (at least), when known.
 */
export function restoreBlockedMessage(
  used: number,
  limit: number,
  keptUntil?: string,
  { locale, t }: Copy = ENGLISH,
): string {
  const toFree = plural(locale, t.quota.canvases, canvasesToFree(used, limit));
  const head = format(t.quota.restoreBlocked, { used, limit, toFree });
  return keptUntil ? `${head} ${format(t.quota.restoreKeptUntil, { date: keptUntil })}` : head;
}
