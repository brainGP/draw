import { NextResponse, type NextRequest } from "next/server";
import { isProtectedPath, SESSION_COOKIES } from "@/lib/auth/redirects";
import { devPagesEnabled } from "@/lib/dev-pages";
import { LOCALE_COOKIE, LOCALE_COOKIE_MAX_AGE } from "@/lib/i18n/config";
import { pickLocale } from "@/lib/i18n/negotiate";
import { isUnprefixedPath, localizePath, splitLocale } from "@/lib/i18n/paths";

/**
 * Every page lives under /<locale>/ (app/[locale]). This proxy:
 *
 * 1. Sends addresses without a language (`/`, old links like `/canvas/abc`, `/login`, Auth.js's
 *    redirects) to the visitor's language: the remembered choice, else the browser's
 *    Accept-Language, else English. A temporary redirect, since the target depends on the
 *    visitor.
 * 2. Remembers the language of a prefixed address (a shared /mn/… link) for next time.
 * 3. Guards signed-in pages optimistically: no session cookie → /<locale>/login. It does NOT
 *    validate the session (that needs the database); every protected page and route handler
 *    re-checks it via `requireUser()`.
 *
 * The API, link previews (/og), Next internals and files never reach it (see `config`).
 */
export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const { locale, path } = splitLocale(pathname);

  // Developer pages (capability probe, later the perf harness) get a real 404 status before
  // anything renders. The page re-checks too, but a streamed page can only show 404 UI with 200.
  if (isDevPath(path) && !devPagesEnabled()) {
    return new NextResponse("Not Found", { status: 404 });
  }

  // Never language-prefixed (the matcher already skips these; this keeps the function safe).
  if (!locale && isUnprefixedPath(pathname)) return NextResponse.next();

  if (!locale) {
    const preferred = pickLocale(
      request.cookies.get(LOCALE_COOKIE)?.value,
      request.headers.get("accept-language"),
    );
    const url = request.nextUrl.clone();
    url.pathname = localizePath(pathname, preferred);
    // Room invitations are shared without a language (/room/CODE), so each friend reads them
    // in theirs. They're served in place, not redirected: some link-preview fetchers stop at
    // a redirect and show no preview at all.
    const res = isInviteLink(pathname) ? NextResponse.rewrite(url) : NextResponse.redirect(url);
    res.headers.set("Vary", "Cookie, Accept-Language");
    return res;
  }

  let res: NextResponse;
  const signedOut = !SESSION_COOKIES.some((name) => request.cookies.has(name));
  if (isProtectedPath(path) && signedOut) {
    const login = new URL(localizePath("/login", locale), request.url);
    login.searchParams.set("callbackUrl", pathname + search);
    res = NextResponse.redirect(login);
  } else {
    res = NextResponse.next();
  }
  if (request.cookies.get(LOCALE_COOKIE)?.value !== locale) {
    res.cookies.set(LOCALE_COOKIE, locale, {
      path: "/",
      maxAge: LOCALE_COOKIE_MAX_AGE,
      sameSite: "lax",
    });
  }
  return res;
}

/** A room invitation link as people share it: /room/CODE (no language, nothing after). */
export function isInviteLink(pathname: string): boolean {
  return /^\/room\/[^/]+\/?$/.test(pathname);
}

export function isDevPath(pathname: string): boolean {
  return pathname === "/dev" || pathname.startsWith("/dev/");
}

export const config = {
  matcher: [
    // Every page path: not the API, link previews, Next internals, metadata images, or files
    // (anything with an extension: /sitemap.xml, /robots.txt, /icon.svg, /manifest.webmanifest).
    "/((?!api/|api$|og/|_next/|_vercel/|__nextjs|\\.well-known/|opengraph-image|twitter-image|apple-icon|icon|.*\\.[A-Za-z0-9]+$).*)",
  ],
};
