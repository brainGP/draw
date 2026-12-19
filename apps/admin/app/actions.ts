"use server";
import { signOut } from "@admin/auth";

/** Ends only this application's session; it is not an administrative data mutation. */
export async function endAdminSession() {
  await signOut({ redirectTo: "/login" });
}
