/** Dates remain UTC and malformed legacy values are visible, never silently trusted. */
export function adminDate(value: unknown): string {
  return value instanceof Date && Number.isFinite(value.getTime())
    ? value
        .toISOString()
        .replace("T", " ")
        .replace(/\.\d{3}Z$/, " UTC")
    : "Not recorded";
}

export function maskEmail(value: unknown): string {
  if (typeof value !== "string") return "Not recorded";
  const at = value.lastIndexOf("@");
  if (at < 1 || at === value.length - 1) return "Not recorded";
  return `${value[0]}•••@${value.slice(at + 1)}`;
}

export function roomExpiry(value: unknown, now: Date): string {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) return "Unassessable expiry";
  return value.getTime() <= now.getTime() ? "Expired" : "Within expiry";
}

export function countLabel(value: unknown): string {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value.toLocaleString("en-US")
    : "Not recorded";
}
