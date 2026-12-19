import { afterEach, describe, expect, it, vi } from "vitest";
import type { Adapter } from "next-auth/adapters";
import { adminAuthOptions } from "../lib/auth/options";

const id = "a".repeat(24);
afterEach(() => vi.unstubAllEnvs());

describe("independent admin authentication", () => {
  function setup() {
    vi.stubEnv("ADMIN_USER_IDS", id);
    const getUserByAccount = vi.fn().mockResolvedValue({ id });
    const createUser = vi.fn();
    const linkAccount = vi.fn();
    const adapter = { getUserByAccount, createUser, linkAccount } as unknown as Adapter;
    const config = adminAuthOptions(adapter, true);
    const attempt = (provider = "google", verified = true) =>
      config.callbacks!.signIn!({
        user: { id, email: "approved@example.com" },
        account: { provider, providerAccountId: "provider-user", type: "oidc" },
        profile: { email: "approved@example.com", email_verified: verified },
      });
    return { getUserByAccount, config, attempt, createUser, linkAccount };
  }
  it("accepts only an existing linked allowlisted account, never an email-only grant", async () => {
    const t = setup();
    expect(await t.attempt()).toBe(true);
    t.getUserByAccount.mockResolvedValue({ id: "b".repeat(24) });
    expect(await t.attempt()).toBe(false);
    t.getUserByAccount.mockResolvedValue(null);
    expect(await t.attempt()).toBe(false);
    expect(t.createUser).not.toHaveBeenCalled();
    expect(t.linkAccount).not.toHaveBeenCalled();
  });
  it("refuses unverified identities, other providers and revoked allowlist entries", async () => {
    const t = setup();
    expect(await t.attempt("google", false)).toBe(false);
    expect(await t.attempt("facebook")).toBe(false);
    expect(t.getUserByAccount).not.toHaveBeenCalled();
    vi.stubEnv("ADMIN_USER_IDS", "");
    expect(await t.attempt()).toBe(false);
  });
  it("cannot enroll or link users and uses distinct host-only HttpOnly secure cookies", async () => {
    const t = setup();
    await expect(
      t.config.adapter!.createUser!({ id, email: "new@example.com", emailVerified: null }),
    ).rejects.toThrow("enrollment is disabled");
    await expect(
      t.config.adapter!.linkAccount!({
        userId: id,
        provider: "google",
        providerAccountId: "new",
        type: "oidc",
      }),
    ).rejects.toThrow("linking is disabled");
    const cookie = t.config.cookies!.sessionToken!;
    expect(cookie.name).toBe("__Host-admin.authjs.session-token");
    expect(cookie.options).toMatchObject({
      httpOnly: true,
      secure: true,
      sameSite: "lax",
      path: "/",
    });
    expect(cookie.options).not.toHaveProperty("domain");
    expect(t.config.session?.maxAge).toBe(8 * 60 * 60);
    expect(t.config.session?.generateSessionToken?.()).toMatch(/^ctadmin\./);
  });
});
