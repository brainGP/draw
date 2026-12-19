import NextAuth from "next-auth";
import { connectAdminDB } from "@admin/lib/db/connect";
import { MongooseAdapter } from "@/lib/auth/mongoose-adapter";
import { adminAuthOptions } from "@admin/lib/auth/options";
import { adminSessionAdapter } from "@admin/lib/auth/session-adapter";

const secure = process.env.NODE_ENV === "production" || /^https:/i.test(process.env.AUTH_URL ?? "");
export const { auth, handlers, signIn, signOut } = NextAuth(
  adminAuthOptions(adminSessionAdapter(MongooseAdapter(connectAdminDB), connectAdminDB), secure),
);
