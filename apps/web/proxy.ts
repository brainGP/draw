import { NextResponse, type NextRequest } from "next/server";
import { isProtectedPath, SESSION_COOKIES } from "@/lib/auth/redirects";

/**
 * Optimistic route guard: redirects to /login when no session cookie is present.
 * It does NOT validate the session (that needs the database); every protected
 * page and route handler re-checks the session itself via `requireUser()`.
 */
export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  if (!isProtectedPath(pathname)) return NextResponse.next();

  const hasSessionCookie = SESSION_COOKIES.some((name) => request.cookies.has(name));
  if (hasSessionCookie) return NextResponse.next();

  const login = new URL("/login", request.url);
  login.searchParams.set("callbackUrl", pathname + search);
  return NextResponse.redirect(login);
}

export const config = {
  matcher: ["/lobby/:path*", "/settings/:path*", "/canvas/:path*"],
};
