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

/**
 * Draw grants: Next.js checked that `user` may send strokes in progress to canvas `canvas`
 * of `room` (the same rules as POST /live) and says until when. Signed with a key derived
 * for grants only, so a ticket never passes as a grant or the reverse. Not spent: a socket
 * keeps using its grant until it expires, then the browser fetches a new one.
 */
export type Grant = {
  room: string;
  user: string;
  canvas: string;
  exp: number;
  /**
   * Who may see this canvas's strokes in progress (Next.js decides: the room's people, or in
   * games those who may see the canvas now). Null in an older grant: publish only.
   */
  audience: Set<string> | null;
};
/** Rooms hold 16 people at most (apps/web ROOM_MAX_PARTICIPANTS); room to spare. */
export const AUDIENCE_MAX = 32;
/** Longest grant accepted (Next.js gives 20 s at most); a longer one is refused. */
export const GRANT_MAX_MS = 60_000;

export function grantKey(secret: string): Buffer {
  return createHmac("sha256", secret).update("dt-grant-v1").digest();
}

export type GrantCheck = { ok: true; grant: Grant } | { ok: false; reason: string };

export function verifyGrant(secret: string, raw: unknown, now = Date.now()): GrantCheck {
  if (typeof raw !== "string" || raw.length > 2048) return { ok: false, reason: "malformed" };
  const dot = raw.indexOf(".");
  if (dot < 1 || dot !== raw.lastIndexOf(".")) return { ok: false, reason: "malformed" };
  const body = raw.slice(0, dot);
  const mac = Buffer.from(raw.slice(dot + 1), "base64url");
  const want = createHmac("sha256", grantKey(secret)).update(body).digest();
  if (mac.length !== want.length || !timingSafeEqual(mac, want))
    return { ok: false, reason: "signature" };
  let p: { r?: unknown; u?: unknown; c?: unknown; e?: unknown; a?: unknown };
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
    typeof p.c !== "string" ||
    !ID.test(p.c) ||
    typeof p.e !== "number"
  )
    return { ok: false, reason: "malformed" };
  let audience: Set<string> | null = null;
  if (p.a !== undefined) {
    if (
      !Array.isArray(p.a) ||
      p.a.length > AUDIENCE_MAX ||
      !p.a.every((x) => typeof x === "string" && ID.test(x))
    )
      return { ok: false, reason: "malformed" };
    audience = new Set(p.a as string[]);
  }
  if (p.e <= now) return { ok: false, reason: "expired" };
  if (p.e > now + GRANT_MAX_MS + 5_000) return { ok: false, reason: "lifetime" };
  return { ok: true, grant: { room: p.r, user: p.u, canvas: p.c, exp: p.e, audience } };
}

/** Signs a grant the way Next.js does (apps/web/lib/realtime/tickets.ts); for tests. */
export function signGrant(
  secret: string,
  room: string,
  user: string,
  canvas: string,
  ttlMs: number,
  now = Date.now(),
  audience?: readonly string[],
): string {
  const payload = {
    r: room,
    u: user,
    c: canvas,
    e: now + ttlMs,
    ...(audience ? { a: audience } : {}),
  };
  const body = b64u(Buffer.from(JSON.stringify(payload)));
  return `${body}.${b64u(createHmac("sha256", grantKey(secret)).update(body).digest())}`;
}

/**
 * Opaque fingerprint of the Redis host, port, database and prefix, keyed with the shared
 * secret: /healthz reports it, and so does the web app's /api/health, so a mismatch between
 * the two (strokes published where the site doesn't listen) shows at a glance. Same function
 * as apps/web/lib/realtime/tickets.ts.
 */
export function redisFingerprint(secret: string, redisUrl: string, prefix: string): string | null {
  let u: URL;
  try {
    u = new URL(redisUrl);
  } catch {
    return null;
  }
  const db = u.pathname.replace(/^\//, "") || "0";
  const where = `${u.hostname.toLowerCase()}:${u.port || "6379"}/${db}|${prefix}`;
  return createHmac("sha256", secret).update(`dt-redis-fp-v1|${where}`).digest("hex").slice(0, 12);
}
