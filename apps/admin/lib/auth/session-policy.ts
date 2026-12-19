import { randomUUID } from "node:crypto";

export const ADMIN_SESSION_PREFIX = "ctadmin.";
export const ADMIN_SESSION_MAX_AGE_MS = 8 * 60 * 60 * 1000;

/** Namespace is an issuance marker; authorization still requires a matching database row. */
export function createAdminSessionToken() {
  return ADMIN_SESSION_PREFIX + randomUUID();
}
export function isAdminSessionToken(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.startsWith(ADMIN_SESSION_PREFIX) &&
    value.length >= ADMIN_SESSION_PREFIX.length + 32 &&
    value.length <= 128
  );
}
