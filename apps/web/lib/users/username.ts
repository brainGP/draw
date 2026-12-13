/**
 * Usernames: the name other people see when drawing together (presence, galleries,
 * join requests). Shared by the browser (live hints) and the server (the real check).
 *
 * Rules: 3–20 characters, lowercase letters, digits, "_" and "."; starts with a letter;
 * no "." at the end and no ".." or "__". Stored lowercase, so "Anna" and "anna" are the
 * same name. Uniqueness is enforced by a unique index on `users.username`.
 */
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
export function usernameProblem(name: string): string | null {
  if (name.length < USERNAME_MIN) return `At least ${USERNAME_MIN} characters`;
  if (name.length > USERNAME_MAX) return `At most ${USERNAME_MAX} characters`;
  if (!/^[a-z]/.test(name)) return "Start with a letter";
  if (!PATTERN.test(name)) return "Use letters, numbers, _ and . only";
  if (name.endsWith(".")) return "Can't end with a dot";
  if (name.includes("..") || name.includes("__")) return "No double dots or underscores";
  if (RESERVED.has(name)) return "That name is reserved";
  return null;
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
