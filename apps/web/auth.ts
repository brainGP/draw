import NextAuth, { type NextAuthConfig } from "next-auth";
import Apple from "next-auth/providers/apple";
import Facebook from "next-auth/providers/facebook";
import Google from "next-auth/providers/google";
import { MongooseAdapter } from "@/lib/auth/mongoose-adapter";
import { allowSignIn, enabledProviders } from "@/lib/auth/providers";
import { connectDB } from "@/lib/db/connect";

const DAY = 24 * 60 * 60;

const enabled = enabledProviders();
const providers: NextAuthConfig["providers"] = [Google];
if (enabled.includes("facebook")) providers.push(Facebook);
if (enabled.includes("apple")) providers.push(Apple);

/** HTTPS deployments (Vercel, or AUTH_URL on https). Apple only works there anyway. */
const onHttps = process.env.VERCEL === "1" || /^https:/i.test(process.env.AUTH_URL ?? "");

/**
 * Apple answers with a cross-site POST (`response_mode=form_post`), and browsers don't send
 * SameSite=Lax cookies on those, so Auth.js would lose its `state` and `nonce` checks and the
 * return address. Those short-lived handshake cookies are SameSite=None (HTTPS only). The
 * session cookie itself stays Lax.
 */
const handshake = (name: string, maxAge?: number) => ({
  name: `__Secure-authjs.${name}`,
  options: { httpOnly: true, sameSite: "none" as const, path: "/", secure: true, maxAge },
});
const cookies: NextAuthConfig["cookies"] =
  enabled.includes("apple") && onHttps
    ? {
        state: handshake("state", 15 * 60),
        nonce: handshake("nonce", 15 * 60),
        callbackUrl: handshake("callback-url"),
      }
    : undefined;

/**
 * Auth.js v5 configuration.
 *
 * - Google OAuth always; Facebook and Apple when their keys are set (lib/auth/providers.ts).
 *   Each uses Auth.js's `state` / PKCE / nonce checks.
 * - Accounts are not linked by email automatically: signing in with a second provider whose
 *   email already has an account is refused (OAuthAccountNotLinked). A signed-in person
 *   connects another provider from Profile, which links it to the account they're in.
 * - Database sessions: the browser stores only an opaque token in an httpOnly,
 *   SameSite=Lax cookie (`__Secure-` prefixed + Secure on HTTPS). Sessions live in
 *   MongoDB, roll for 30 days, end after 90 days at the latest, and can be revoked.
 */
export const { handlers, auth, signIn, signOut } = NextAuth({
  adapter: MongooseAdapter(connectDB),
  providers,
  cookies,
  session: {
    strategy: "database",
    maxAge: 30 * DAY, // rolling 30-day session (90-day absolute cap in the adapter)
    updateAge: DAY, // extend the expiry at most once per day
  },
  pages: {
    signIn: "/login",
    error: "/login", // errors arrive as /login?error=<code>
  },
  callbacks: {
    signIn({ account, profile }) {
      return allowSignIn(account?.provider, profile ?? undefined);
    },
    session({ session, user }) {
      session.user.id = user.id;
      session.user.username = user.username ?? null;
      return session;
    },
  },
});
