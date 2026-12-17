import { describe, expect, it } from "vitest";
import { contentSecurityPolicy, realtimeOrigin, securityHeaders } from "@/lib/security/headers";

const directives = (csp: string) =>
  Object.fromEntries(
    csp.split(";").map((d) => {
      const [k, ...v] = d.trim().split(/\s+/);
      return [k, v];
    }),
  );

describe("security headers", () => {
  it("sets the helmet set", () => {
    const keys = securityHeaders().map((h) => h.key);
    for (const k of [
      "Content-Security-Policy",
      "Strict-Transport-Security",
      "X-Content-Type-Options",
      "X-Frame-Options",
      "Referrer-Policy",
      "Permissions-Policy",
      "Cross-Origin-Opener-Policy",
      "Cross-Origin-Resource-Policy",
      "X-DNS-Prefetch-Control",
      "X-Permitted-Cross-Domain-Policies",
      "Origin-Agent-Cluster",
    ]) {
      expect(keys).toContain(k);
    }
  });

  it("keeps production scripts and connections on this site", () => {
    const d = directives(contentSecurityPolicy());
    expect(d["script-src"]).not.toContain("'unsafe-eval'");
    expect(d["script-src"]).not.toContain("*");
    expect(d["connect-src"]).not.toContain("ws:");
    expect(d["object-src"]).toEqual(["'none'"]);
    expect(d["frame-ancestors"]).toEqual(["'none'"]);
    expect(d["base-uri"]).toEqual(["'self'"]);
    expect(d["form-action"]).toContain("https://accounts.google.com");
    expect(d["form-action"]).toContain("https://appleid.apple.com");
  });

  it("adds only the realtime service's wss:// origin to connect-src", () => {
    expect(realtimeOrigin("wss://drawtogether.fly.dev")).toBe("wss://drawtogether.fly.dev");
    expect(realtimeOrigin("wss://rt.example.com:8443/x?y")).toBe("wss://rt.example.com:8443");
    expect(realtimeOrigin("ws://localhost:8080")).toBe("ws://localhost:8080");
    for (const bad of ["ws://drawtogether.fly.dev", "https://x.dev", "javascript:x", "", undefined])
      expect(realtimeOrigin(bad)).toBeNull();
    const d = directives(contentSecurityPolicy({ realtime: "wss://drawtogether.fly.dev" }));
    expect(d["connect-src"]).toEqual(["'self'", "blob:", "data:", "wss://drawtogether.fly.dev"]);
    expect(directives(contentSecurityPolicy())["connect-src"]).toEqual([
      "'self'",
      "blob:",
      "data:",
    ]);
  });

  it("allows eval and the hot-reload socket only in development", () => {
    const d = directives(contentSecurityPolicy({ dev: true }));
    expect(d["script-src"]).toContain("'unsafe-eval'");
    expect(d["connect-src"]).toContain("ws:");
  });

  it("lets only the checkout page load Paddle, and only Paddle's frame ask for payment", () => {
    const plain = directives(contentSecurityPolicy());
    expect(plain["frame-src"]).toEqual(["'none'"]);
    expect(plain["script-src"].join(" ")).not.toContain("paddle");
    const d = directives(contentSecurityPolicy({ checkout: true }));
    expect(d["script-src"]).toContain("https://cdn.paddle.com");
    expect(d["frame-src"]).toEqual(["https://*.paddle.com"]);
    expect(d["connect-src"]).toContain("https://*.paddle.com");
    expect(d["frame-ancestors"]).toEqual(["'none'"]);
    const value = (h: { key: string; value: string }[], key: string) =>
      h.find((x) => x.key === key)?.value;
    expect(value(securityHeaders(), "Permissions-Policy")).toContain("payment=()");
    expect(value(securityHeaders(), "Cross-Origin-Opener-Policy")).toBe("same-origin");
    const pay = securityHeaders({ checkout: true });
    expect(value(pay, "Permissions-Policy")).toContain(
      'payment=(self "https://buy.paddle.com" "https://sandbox-buy.paddle.com")',
    );
    expect(value(pay, "Cross-Origin-Opener-Policy")).toBe("same-origin-allow-popups");
  });
});
