import "server-only";
import type { Adapter } from "next-auth/adapters";
import { Session } from "@/models/Session";
import { isAdminId } from "@admin/lib/admin/policy";
import { ADMIN_SESSION_MAX_AGE_MS, isAdminSessionToken } from "./session-policy";

/** Sharing a collection must not make a public-site session an admin-issued session. */
export function adminSessionAdapter(
  base: Adapter,
  connect: () => Promise<unknown>,
  clock = () => new Date(),
): Adapter {
  async function load(token: string) {
    if (!isAdminSessionToken(token)) return null;
    await connect();
    const row = await Session.findOne({ sessionToken: token })
      .select("userId createdAt expires")
      .lean();
    const now = clock().getTime();
    if (
      !row ||
      !isAdminId(String(row.userId)) ||
      !(row.createdAt instanceof Date) ||
      !Number.isFinite(row.createdAt.getTime()) ||
      !(row.expires instanceof Date) ||
      !Number.isFinite(row.expires.getTime()) ||
      row.createdAt.getTime() > now ||
      row.expires.getTime() <= now ||
      row.createdAt.getTime() + ADMIN_SESSION_MAX_AGE_MS <= now
    )
      return null;
    return row;
  }
  return {
    ...base,
    async createSession(session) {
      if (
        !isAdminSessionToken(session.sessionToken) ||
        !isAdminId(session.userId) ||
        !(session.expires instanceof Date) ||
        !Number.isFinite(session.expires.getTime())
      )
        throw new Error("Admin session issuance refused");
      const expires = new Date(
        Math.min(session.expires.getTime(), clock().getTime() + ADMIN_SESSION_MAX_AGE_MS),
      );
      if (expires.getTime() <= clock().getTime() || !base.createSession)
        throw new Error("Admin session issuance refused");
      return base.createSession({ ...session, expires });
    },
    async getSessionAndUser(token) {
      const row = await load(token);
      if (!row) return null;
      const result = await base.getSessionAndUser?.(token);
      if (
        !result ||
        result.user.id !== String(row.userId) ||
        result.session.userId !== String(row.userId) ||
        !(result.session.expires instanceof Date) ||
        !Number.isFinite(result.session.expires.getTime())
      )
        return null;
      const expires = new Date(
        Math.min(
          result.session.expires.getTime(),
          row.createdAt.getTime() + ADMIN_SESSION_MAX_AGE_MS,
        ),
      );
      return expires.getTime() > clock().getTime()
        ? { ...result, session: { ...result.session, expires } }
        : null;
    },
    async updateSession(session) {
      const row = await load(session.sessionToken);
      if (!row || !base.updateSession) return null;
      const requested = session.expires ?? row.expires;
      if (!(requested instanceof Date) || !Number.isFinite(requested.getTime())) return null;
      const expires = new Date(
        Math.min(requested.getTime(), row.createdAt.getTime() + ADMIN_SESSION_MAX_AGE_MS),
      );
      if (expires.getTime() <= clock().getTime()) return null;
      // Never forward a caller-supplied userId or any other session mutation.
      return base.updateSession({ sessionToken: session.sessionToken, expires });
    },
    async deleteSession(token) {
      if (isAdminSessionToken(token)) await base.deleteSession?.(token);
    },
  };
}
