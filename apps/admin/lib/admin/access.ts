import "server-only";
import { ApiError } from "@/lib/api/errors";
import { getCurrentAdminUser } from "@admin/lib/auth/session";
import { isAdminId } from "./policy";

/** Rechecked at each data entry point. No caller-supplied actor or reusable grant token. */
export async function requireAdmin() {
  const user = await getCurrentAdminUser();
  if (!user) throw ApiError.unauthorized();
  if (!isAdminId(user.id)) throw ApiError.forbidden();
  return user;
}
