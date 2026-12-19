import "server-only";
import type { NextAuthConfig } from "next-auth";
import type { Adapter } from "next-auth/adapters";
import Google from "next-auth/providers/google";
import { allowSignIn } from "@/lib/auth/providers";
import { isAdminId } from "@admin/lib/admin/policy";
import { ADMIN_SESSION_MAX_AGE_MS, createAdminSessionToken } from "./session-policy";

/** No enrollment or automatic account linking via the admin application. */
export function adminAuthOptions(adapter: Adapter, secure: boolean): NextAuthConfig {
  const prefix = secure ? "__Host-" : "";
  return {
    adapter: {
      ...adapter,
      createUser: async () => {
        throw new Error("Admin account enrollment is disabled");
      },
      linkAccount: async () => {
        throw new Error("Admin account linking is disabled");
      },
    },
    providers: [Google],
    pages: { signIn: "/login", error: "/login" },
    session: {
      strategy: "database",
      maxAge: ADMIN_SESSION_MAX_AGE_MS / 1000,
      updateAge: 15 * 60,
      generateSessionToken: createAdminSessionToken,
    },
    cookies: {
      sessionToken: {
        name: `${prefix}admin.authjs.session-token`,
        options: { httpOnly: true, secure, sameSite: "lax", path: "/" },
      },
      csrfToken: {
        name: `${prefix}admin.authjs.csrf-token`,
        options: { httpOnly: true, secure, sameSite: "lax", path: "/" },
      },
      callbackUrl: {
        name: `${prefix}admin.authjs.callback-url`,
        options: { httpOnly: true, secure, sameSite: "lax", path: "/" },
      },
      state: {
        name: `${prefix}admin.authjs.state`,
        options: { httpOnly: true, secure, sameSite: "lax", path: "/", maxAge: 900 },
      },
      pkceCodeVerifier: {
        name: `${prefix}admin.authjs.pkce.code_verifier`,
        options: { httpOnly: true, secure, sameSite: "lax", path: "/", maxAge: 900 },
      },
      nonce: {
        name: `${prefix}admin.authjs.nonce`,
        options: { httpOnly: true, secure, sameSite: "lax", path: "/", maxAge: 900 },
      },
    },
    callbacks: {
      async signIn({ account, profile }) {
        if (account?.provider !== "google" || !allowSignIn("google", profile)) return false;
        const linked = await adapter.getUserByAccount?.({
          provider: "google",
          providerAccountId: account.providerAccountId,
        });
        return !!linked && isAdminId(linked.id);
      },
      session({ session, user }) {
        session.user.id = user.id;
        return session;
      },
    },
  };
}
