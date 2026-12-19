import "server-only";

/** Server configuration, never a browser claim or an email/domain-based grant. */
export function isAdminId(id: string, configured = process.env.ADMIN_USER_IDS): boolean {
  if (
    typeof id !== "string" ||
    !/^[a-f\d]{24}$/i.test(id) ||
    !configured ||
    configured.length > 4096
  )
    return false;
  const ids = configured.split(",").map((value) => value.trim());
  // A malformed configuration closes access for everyone, rather than partially granting it.
  if (!ids.length || ids.some((value) => !/^[a-f\d]{24}$/i.test(value))) return false;
  return ids.some((value) => value.toLowerCase() === id.toLowerCase());
}
