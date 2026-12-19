/**
 * Usernames: the name other people see when drawing together (presence, galleries,
 * join requests). Shared by the browser (live hints) and the server (the real check).
 *
 * Rules: 3–20 characters, lowercase letters, digits, "_" and "."; starts with a letter;
 * no "." at the end and no ".." or "__". Stored lowercase, so "Anna" and "anna" are the
 * same name. Uniqueness is enforced by a unique index on `users.username`.
 */
import { format } from "@/lib/i18n/format";
import { en } from "@/lib/i18n/messages/en";

export const USERNAME_MIN = 3;
export const USERNAME_MAX = 20;

const PATTERN = /^[a-z][a-z0-9_.]*$/;

/** Names that would read as the app speaking, or that lead to confusing pages. */
const RESERVED = new Set([
  "admin",
  "administrator",
  "api",
  "app",
  "canvas",
  "canvases",
  "drawtogether",
  "draw_together",
  "help",
  "host",
  "login",
  "logout",
  "me",
  "mod",
  "moderator",
  "null",
  "owner",
  "root",
  "room",
  "rooms",
  "settings",
  "someone",
  "staff",
  "support",
  "system",
  "undefined",
  "you",
]);

export function normalizeUsername(raw: string): string {
  return raw.trim().replace(/^@/, "").toLowerCase();
}

/** Why `name` (already normalized) can't be a username, or null when it's fine. */
export type UsernameProblem =
  "tooShort" | "tooLong" | "letterFirst" | "charset" | "trailingDot" | "doubled" | "reserved";

/** What's wrong with a username, as a key pages translate (null when it's fine). */
export function usernameProblemKey(name: string): UsernameProblem | null {
  if (name.length < USERNAME_MIN) return "tooShort";
  if (name.length > USERNAME_MAX) return "tooLong";
  if (!/^[a-z]/.test(name)) return "letterFirst";
  if (!PATTERN.test(name)) return "charset";
  if (name.endsWith(".")) return "trailingDot";
  if (name.includes("..") || name.includes("__")) return "doubled";
  if (RESERVED.has(name)) return "reserved";
  return null;
}

/** The same in words, English by default (the server's API errors). */
export function usernameProblem(
  name: string,
  problems: Record<UsernameProblem, string> = en.username.problems,
): string | null {
  const key = usernameProblemKey(name);
  return key ? format(problems[key], { min: USERNAME_MIN, max: USERNAME_MAX }) : null;
}

/**
 * A starting suggestion from the account's name or email: "Anna Smith" → "annasmith".
 * It may still be taken; the server checks.
 */
export function suggestUsername(name: string | null, email: string): string {
  const source = name?.trim() || email.split("@")[0] || "";
  let base = source
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9_.]+/g, "")
    .replace(/[._]{2,}/g, "_")
    .replace(/^[^a-z]+/, "")
    .replace(/\.+$/, "")
    .slice(0, USERNAME_MAX);
  if (base.length < USERNAME_MIN) base = `artist${base}`.slice(0, USERNAME_MAX);
  if (RESERVED.has(base)) base = `${base}_art`;
  return usernameProblem(base) ? "artist" : base;
}

/** What the "Delete account" dialog asks to type: the username, or "delete" before one exists. */
export function deleteConfirmation(username: string | null): string {
  return username ?? "delete";
}
