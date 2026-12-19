import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { isProtectedPath, safeCallbackPath } from "@/lib/auth/redirects";
import { proxy } from "@/proxy";

describe("safeCallbackPath", () => {
  it.each([
    ["/canvas", "/canvas"],
    ["/canvas/abc?x=1", "/canvas/abc?x=1"],
    ["//evil.com", "/canvas"],
    ["/\\evil.com", "/canvas"],
    ["https://evil.com", "/canvas"],
    ["javascript:alert(1)", "/canvas"],
    ["/ok\r\nSet-Cookie:x", "/canvas"],
    [undefined, "/canvas"],
  ])("%s → %s", (input, expected) => expect(safeCallbackPath(input)).toBe(expected));
});

describe("isProtectedPath", () => {
  it("matches protected sections only", () => {
    expect(isProtectedPath("/lobby")).toBe(true);
    expect(isProtectedPath("/canvas/123")).toBe(true);
    // Rooms check the session themselves (signed out: an invite card for link previews).
    expect(isProtectedPath("/room/K7MQ2XDP")).toBe(false);
    expect(isProtectedPath("/settings")).toBe(true);
    expect(isProtectedPath("/lobbyist")).toBe(false);
    expect(isProtectedPath("/login")).toBe(false);
    expect(isProtectedPath("/")).toBe(false);
  });
});

describe("proxy route guard", () => {
  it("sends old unprefixed addresses to the visitor's language, keeping the query", () => {
    const res = proxy(new NextRequest("http://localhost:3000/settings?tab=profile"));
    expect(res.status).toBe(307);
    const loc = new URL(res.headers.get("location")!);
    expect(loc.pathname).toBe("/en/settings");
    expect(loc.searchParams.get("tab")).toBe("profile");
    expect(res.headers.get("vary")).toMatch(/Accept-Language/);
  });

  it("redirects signed-out visitors to /<locale>/login with a callbackUrl", () => {
    const res = proxy(new NextRequest("http://localhost:3000/mn/settings?tab=profile"));
    expect(res.status).toBe(307);
    const loc = new URL(res.headers.get("location")!);
    expect(loc.pathname).toBe("/mn/login");
    expect(loc.searchParams.get("callbackUrl")).toBe("/mn/settings?tab=profile");
  });

  it("lets requests with a session cookie through (the page re-validates it)", () => {
    const req = new NextRequest("http://localhost:3000/en/canvas", {
      headers: { cookie: "authjs.session-token=abc" },
    });
    expect(proxy(req).headers.get("location")).toBeNull();
  });

  it("ignores public paths", () => {
    expect(proxy(new NextRequest("http://localhost:3000/en")).headers.get("location")).toBeNull();
    expect(
      proxy(new NextRequest("http://localhost:3000/mn/login")).headers.get("location"),
    ).toBeNull();
  });
});
