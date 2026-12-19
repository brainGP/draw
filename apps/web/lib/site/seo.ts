import { FREE_LIMITS } from "@/lib/billing/plans";
import { CANVAS_MAX_SIDE } from "@/lib/projects/constants";
import { format } from "@/lib/i18n/format";
import { en, type Messages } from "@/lib/i18n/messages/en";

/**
 * Search copy: the words people type ("draw online", "online drawing", "drawing canvas",
 * "draw with friends") in the title, description, headings and FAQ. Written for people
 * first: every sentence is true of the app as it is.
 */
export const SEO_TITLE = en.meta.title;
export const SEO_DESCRIPTION = en.meta.description;

/** English search keywords (the meta keywords tag is only set on English pages). */
export const SEO_KEYWORDS = [
  "draw online",
  "online drawing",
  "drawing canvas",
  "draw canvas online",
  "free drawing app",
  "draw with friends",
  "draw together online",
  "collaborative drawing",
  "multiplayer drawing game",
  "online paint",
];

/**
 * The landing page FAQ in one language, with the numbers filled in. Shown on the page and
 * given to search engines as FAQPage data: keep them equal.
 */
export function faq(t: Messages): { q: string; a: string }[] {
  const vars = { projects: FREE_LIMITS.projects, maxSide: CANVAS_MAX_SIDE };
  return t.faq.map(({ q, a }) => ({ q, a: format(a, vars) }));
}
