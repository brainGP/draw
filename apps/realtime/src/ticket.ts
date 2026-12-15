import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * Room tickets: how the realtime service knows who is connecting without a second sign-in.
 *
 * Next.js checks the Auth.js session and room membership, then signs
 *   base64url(JSON {r: roomId, u: userId, e: expiresAtMs, j: random id}) "." base64url(HMAC)
 * with REALTIME_TICKET_SECRET, a secret only the two services hold. A ticket lives 60 s and
 * is spent once (the realtime service records `j` in Redis), so a copied ticket can't be
 * replayed. The session cookie itself never goes to the realtime host.
 */
export type Ticket = { room: string; user: string; exp: number; jti: string };

export const TICKET_TTL_MS = 60_000;
const ID = /^[a-f0-9]{24}$/;

const b64u = (b: Buffer) => b.toString("base64url");

export function signTicket(
  secret: string,
  room: string,
  user: string,
  now = Date.now(),
  ttlMs = TICKET_TTL_MS,
): string {
  if (!ID.test(room) || !ID.test(user)) throw new Error("Invalid room or user id");
  const body = b64u(
    Buffer.from(JSON.stringify({ r: room, u: user, e: now + ttlMs, j: b64u(randomBytes(12)) })),
  );
  const mac = b64u(createHmac("sha256", secret).update(body).digest());
  return `${body}.${mac}`;
}

export type TicketCheck = { ok: true; ticket: Ticket } | { ok: false; reason: string };

/** Checks the signature, shape and expiry. Spending it (once only) is the caller's job. */
export function verifyTicket(secret: string, raw: string, now = Date.now()): TicketCheck {
  if (typeof raw !== "string" || raw.length > 512) return { ok: false, reason: "malformed" };
  const dot = raw.indexOf(".");
  if (dot < 1 || dot !== raw.lastIndexOf(".")) return { ok: false, reason: "malformed" };
  const body = raw.slice(0, dot);
  const mac = Buffer.from(raw.slice(dot + 1), "base64url");
  const want = createHmac("sha256", secret).update(body).digest();
  if (mac.length !== want.length || !timingSafeEqual(mac, want))
    return { ok: false, reason: "signature" };
  let p: { r?: unknown; u?: unknown; e?: unknown; j?: unknown };
  try {
    p = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return { ok: false, reason: "malformed" };
  }
  if (
    typeof p.r !== "string" ||
    !ID.test(p.r) ||
    typeof p.u !== "string" ||
    !ID.test(p.u) ||
    typeof p.e !== "number" ||
    typeof p.j !== "string" ||
    p.j.length < 8 ||
    p.j.length > 64
  )
    return { ok: false, reason: "malformed" };
  if (p.e <= now) return { ok: false, reason: "expired" };
  // A ticket from the future (clock skew or a forged long life) is refused too.
  if (p.e > now + TICKET_TTL_MS + 5_000) return { ok: false, reason: "lifetime" };
  return { ok: true, ticket: { room: p.r, user: p.u, exp: p.e, jti: p.j } };
}
