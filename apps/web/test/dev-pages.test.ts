import { afterEach, describe, expect, it, vi } from "vitest";
import { devPagesEnabled } from "@/lib/dev-pages";

// The capability probe (and later the perf harness) must 404 in production by default.
describe("developer page gate", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("is closed in production without the flag", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("DRAWTOGETHER_DEV_PAGES", "");
    expect(devPagesEnabled()).toBe(false);
    vi.stubEnv("DRAWTOGETHER_DEV_PAGES", "true"); // only the exact value "1" opens it
    expect(devPagesEnabled()).toBe(false);
  });

  it("opens in production only with DRAWTOGETHER_DEV_PAGES=1", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("DRAWTOGETHER_DEV_PAGES", "1");
    expect(devPagesEnabled()).toBe(true);
  });

  it("is open in development and test", () => {
    vi.stubEnv("NODE_ENV", "development");
    expect(devPagesEnabled()).toBe(true);
  });
});

describe("developer page proxy gate", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("returns a real 404 status for /dev pages in production without the flag", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("DRAWTOGETHER_DEV_PAGES", "");
    const { NextRequest } = await import("next/server");
    const { proxy } = await import("@/proxy");
    for (const path of ["/dev", "/dev/caps", "/dev/perf?x=1", "/en/dev/caps", "/mn/dev"]) {
      const res = proxy(new NextRequest(`http://localhost${path}`));
      expect(res.status, path).toBe(404);
      expect(await res.text()).toBe("Not Found");
    }
  });

  it("lets /dev pages through when enabled, and leaves look-alike paths alone", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("DRAWTOGETHER_DEV_PAGES", "1");
    const { NextRequest } = await import("next/server");
    const { proxy, isDevPath } = await import("@/proxy");
    expect(
      proxy(new NextRequest("http://localhost/en/dev/caps")).headers.get("x-middleware-next"),
    ).toBe("1");
    // The old address still works: it goes to the same page in the visitor's language.
    expect(
      new URL(proxy(new NextRequest("http://localhost/dev/caps")).headers.get("location")!)
        .pathname,
    ).toBe("/en/dev/caps");
    expect(isDevPath("/devices")).toBe(false);
    expect(isDevPath("/developer")).toBe(false);
  });
});
