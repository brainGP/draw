/**
 * Sign-in providers. Google is always on; Facebook and Apple turn on when their keys are
 * set (AUTH_FACEBOOK_ID/SECRET, AUTH_APPLE_ID/SECRET), so a deployment without them shows
 * only the providers it can actually complete.
 *
 * No server-only import: the provider list is plain data, read by server components and
 * passed to the client buttons as props.
 */
export const SIGN_IN_PROVIDERS = ["google", "facebook", "apple"] as const;
export type SignInProvider = (typeof SIGN_IN_PROVIDERS)[number];

export const PROVIDER_LABEL: Record<SignInProvider, string> = {
  google: "Google",
  facebook: "Facebook",
  apple: "Apple",
};

/** Where each provider's consent page lives: the only off-site address sign-in may open. */
export const PROVIDER_ORIGINS: Record<SignInProvider, readonly string[]> = {
  google: ["https://accounts.google.com"],
  facebook: ["https://www.facebook.com", "https://m.facebook.com"],
  apple: ["https://appleid.apple.com"],
};

export function isSignInProvider(v: unknown): v is SignInProvider {
  return typeof v === "string" && (SIGN_IN_PROVIDERS as readonly string[]).includes(v);
}

type Env = Record<string, string | undefined>;

/** The providers this deployment can complete, in button order. */
export function enabledProviders(env: Env = process.env): SignInProvider[] {
  const has = (id: string, secret: string) => Boolean(env[id]?.trim() && env[secret]?.trim());
  const list: SignInProvider[] = ["google"];
  if (has("AUTH_FACEBOOK_ID", "AUTH_FACEBOOK_SECRET")) list.push("facebook");
  if (has("AUTH_APPLE_ID", "AUTH_APPLE_SECRET")) list.push("apple");
  return list;
}

/**
 * Whether a provider's account may sign in. Every account must come with an email the
 * provider has confirmed, because the email identifies the account here:
 *  - Google and Apple say so in `email_verified` (Apple sometimes sends the string "true").
 *  - Facebook only ever returns an email its owner has confirmed, and returns none at all
 *    for accounts without one (for example phone-only accounts): those are refused.
 */
export function allowSignIn(
  provider: string | undefined,
  profile: { email?: unknown; email_verified?: unknown } | undefined,
): boolean {
  const email = typeof profile?.email === "string" ? profile.email.trim() : "";
  if (!email) return false;
  const verified = profile?.email_verified === true || profile?.email_verified === "true";
  switch (provider) {
    case "google":
    case "apple":
      return verified;
    case "facebook":
      return true;
    default:
      return false;
  }
}
