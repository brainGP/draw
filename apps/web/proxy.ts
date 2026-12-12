import { NextResponse, type NextRequest } from "next/server";
import { isProtectedPath, SESSION_COOKIES } from "@/lib/auth/redirects";
import { devPagesEnabled } from "@/lib/dev-pages";

/**
 * Optimistic route guard: redirects to /login when no session cookie is present.
 * It does NOT validate the session (that needs the database); every protected
 * page and route handler re-checks the session itself via `requireUser()`.
 */
export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  // Developer pages (capability probe, later the perf harness) get a real 404 status before
  // anything renders. The page re-checks too, but a streamed page can only show 404 UI with 200.
  if (isDevPath(pathname)) {
    return devPagesEnabled() ? NextResponse.next() : new NextResponse("Not Found", { status: 404 });
  }
  if (!isProtectedPath(pathname)) return NextResponse.next();

  const hasSessionCookie = SESSION_COOKIES.some((name) => request.cookies.has(name));
  if (hasSessionCookie) return NextResponse.next();

  const login = new URL("/login", request.url);
  login.searchParams.set("callbackUrl", pathname + search);
  return NextResponse.redirect(login);
}

export function isDevPath(pathname: string): boolean {
  return pathname === "/dev" || pathname.startsWith("/dev/");
}

export const config = {
  matcher: ["/lobby/:path*", "/settings/:path*", "/canvas/:path*", "/room/:path*", "/dev/:path*"],
};
