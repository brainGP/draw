import NextAuth from "next-auth";
import Google from "next-auth/providers/google";
import { MongooseAdapter } from "@/lib/auth/mongoose-adapter";
import { connectDB } from "@/lib/db/connect";

const DAY = 24 * 60 * 60;

/**
 * Auth.js v5 configuration.
 *
 * - Google OAuth (PKCE + state, handled by Auth.js). Reads AUTH_GOOGLE_ID / AUTH_GOOGLE_SECRET.
 * - Database sessions: the browser stores only an opaque token in an httpOnly,
 *   SameSite=Lax cookie (`__Secure-` prefixed + Secure on HTTPS). Sessions live in
 *   MongoDB and can be revoked server-side.
 */
export const { handlers, auth, signIn, signOut } = NextAuth({
  adapter: MongooseAdapter(connectDB),
  providers: [Google],
  session: {
    strategy: "database",
    maxAge: 30 * DAY, // rolling 30-day session
    updateAge: DAY, // extend the expiry at most once per day
  },
  pages: {
    signIn: "/login",
    error: "/login", // errors arrive as /login?error=<code>
  },
  callbacks: {
    signIn({ account, profile }) {
      // Only accept Google accounts whose email Google has verified.
      if (account?.provider === "google") return profile?.email_verified === true;
      return false;
    },
    session({ session, user }) {
      session.user.id = user.id;
      return session;
    },
  },
});
