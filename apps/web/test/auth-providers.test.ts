import { describe, expect, it } from "vitest";
import { allowSignIn, enabledProviders, isSignInProvider } from "@/lib/auth/providers";

describe("sign-in providers", () => {
  it("always offers Google; Facebook and Apple only with both keys", () => {
    expect(enabledProviders({})).toEqual(["google"]);
    expect(enabledProviders({ AUTH_FACEBOOK_ID: "id" })).toEqual(["google"]);
    expect(enabledProviders({ AUTH_APPLE_ID: "id", AUTH_APPLE_SECRET: "  " })).toEqual(["google"]);
    expect(
      enabledProviders({
        AUTH_FACEBOOK_ID: "a",
        AUTH_FACEBOOK_SECRET: "b",
        AUTH_APPLE_ID: "c",
        AUTH_APPLE_SECRET: "d",
      }),
    ).toEqual(["google", "facebook", "apple"]);
  });

  it("accepts only accounts with a confirmed email", () => {
    const email = "a@example.com";
    expect(allowSignIn("google", { email, email_verified: true })).toBe(true);
    expect(allowSignIn("google", { email, email_verified: false })).toBe(false);
    expect(allowSignIn("google", { email })).toBe(false);
    expect(allowSignIn("apple", { email, email_verified: "true" })).toBe(true);
    expect(allowSignIn("apple", { email, email_verified: "false" })).toBe(false);
    expect(allowSignIn("facebook", { email })).toBe(true);
    expect(allowSignIn("facebook", {})).toBe(false); // phone-only Facebook account
    expect(allowSignIn("facebook", { email: "  " })).toBe(false);
    expect(allowSignIn("github", { email, email_verified: true })).toBe(false);
    expect(allowSignIn(undefined, undefined)).toBe(false);
  });

  it("recognizes provider ids", () => {
    expect(isSignInProvider("apple")).toBe(true);
    expect(isSignInProvider("credentials")).toBe(false);
    expect(isSignInProvider(null)).toBe(false);
  });
});
