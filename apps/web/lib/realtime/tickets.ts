import "server-only";
import { createHmac, randomBytes } from "node:crypto";

/**
 * Signed passes for the realtime service (apps/realtime, on Fly.io). Next.js checks the
 * session and the room rules; the service only checks signatures, so it needs no database.
 *
 * - Ticket: who may open a socket to which room. `{r, u, e, j}`, 60 s, spent once by the
 *   service. Same format as apps/realtime/src/ticket.ts.
 * - Draw grant: who may send strokes in progress to which canvas, until when, and who may
 *   see them (`a`, the audience: the service sends to these people's sockets). `{r, u, c, e, a}`,
 *   signed with a key derived for grants only, so a ticket is never a grant or the reverse.
 *   Its lifetime follows the room rules (LIVE_GRANT_* below).
 *
 * Both are `base64url(JSON) "." base64url(HMAC-SHA256)`. REALTIME_TICKET_SECRET is shared
 * by the two services only.
 */

export const TICKET_TTL_MS = 60_000;
const ID = /^[a-f0-9]{24}$/;
const b64u = (b: Buffer) => b.toString("base64url");

export type RealtimeEnv = { url: string; origin: string; secret: string };

/** The realtime service's settings, or null when it is off (then rooms use POST /live). */
export function realtimeEnv(
  env: Record<string, string | undefined> = process.env,
): RealtimeEnv | null {
  const url = env.REALTIME_URL?.trim() ?? "";
  const secret = env.REALTIME_TICKET_SECRET ?? "";
  if (!url || secret.length < 32) return null;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
  if (u.protocol !== "wss:" && !(local && u.protocol === "ws:")) return null;
  if (u.pathname !== "/" || u.search || u.hash || u.username || u.password) return null;
  return { url: u.origin.replace(/^http/, "ws"), origin: `${u.protocol}//${u.host}`, secret };
}

function sign(key: Buffer | string, payload: object): string {
  const body = b64u(Buffer.from(JSON.stringify(payload)));
  return `${body}.${b64u(createHmac("sha256", key).update(body).digest())}`;
}

/** The key grants are signed with: derived from the shared secret, never the secret itself. */
export function grantKey(secret: string): Buffer {
  return createHmac("sha256", secret).update("dt-grant-v1").digest();
}

export function signTicket(secret: string, room: string, user: string, now = Date.now()): string {
  if (!ID.test(room) || !ID.test(user)) throw new Error("Invalid room or user id");
  return sign(secret, { r: room, u: user, e: now + TICKET_TTL_MS, j: b64u(randomBytes(12)) });
}

export function signGrant(
  secret: string,
  room: string,
  user: string,
  canvas: string,
  ttlMs: number,
  now = Date.now(),
  /** Who may see this canvas's strokes in progress: the service sends them only to these. */
  audience?: readonly string[],
): string {
  if (!ID.test(room) || !ID.test(user) || !ID.test(canvas)) throw new Error("Invalid id");
  if (audience && (audience.length > 32 || !audience.every((a) => ID.test(a))))
    throw new Error("Invalid audience");
  return sign(grantKey(secret), {
    r: room,
    u: user,
    c: canvas,
    e: now + ttlMs,
    ...(audience ? { a: [...audience] } : {}),
  });
}

/**
 * A short, opaque fingerprint of where realtime events go: the Redis host, port, database
 * and key prefix, keyed with the shared secret. The web app's /api/health and the realtime
 * service's /healthz both report it, so one look shows whether the two use the same Redis
 * database, prefix and secret (a mismatch silently loses strokes in progress). Without the
 * secret it can't be turned back into a host name. Same function as apps/realtime/src/ticket.ts.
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
