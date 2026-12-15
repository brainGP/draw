import "server-only";
import { createHmac, hkdfSync, timingSafeEqual } from "node:crypto";

/**
 * The one-click "stop these emails" link: `?u=<userId>&t=<token>`, where the token is the
 * first 16 bytes of HMAC-SHA256 over the user id, with a key derived (HKDF) from AUTH_SECRET
 * for this purpose only. It can only turn reminder emails off, for that one person.
 */
const INFO = "drawtogether/email-unsubscribe/v1";
let cached: { secret: string; key: Buffer } | null = null;

function key(): Buffer {
  const secret = process.env.AUTH_SECRET;
  if (!secret) throw new Error("AUTH_SECRET is not set");
  if (cached?.secret !== secret) {
    cached = { secret, key: Buffer.from(hkdfSync("sha256", secret, "", INFO, 32)) };
  }
  return cached.key;
}

export function unsubscribeToken(userId: string): string {
  return createHmac("sha256", key()).update(userId).digest().subarray(0, 16).toString("base64url");
}

export function validUnsubscribeToken(userId: string, token: string): boolean {
  const want = Buffer.from(unsubscribeToken(userId), "base64url");
  const got = Buffer.from(token, "base64url");
  return got.length === want.length && timingSafeEqual(got, want);
}
