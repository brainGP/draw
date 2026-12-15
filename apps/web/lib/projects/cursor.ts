import "server-only";
import { createHmac, hkdfSync, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import "@/lib/zod-browser";
import { ApiError } from "@/lib/api/errors";
import { API_SORTS, NAME_MAX, type ApiSortKey } from "./constants";

/**
 * Opaque, signed page tokens for project lists.
 *
 * Format: `<payload>.<signature>`, both base64url.
 * - payload = JSON `{ s: sort, v: last value, id: last project id }`
 * - signature = first 16 bytes of HMAC-SHA256(key, userId + "." + payload), with the key
 *   derived (HKDF) from AUTH_SECRET for this purpose only.
 *
 * The signature binds a token to the user it was issued to, and the payload records the
 * sort it belongs to. A token that was altered, forged, issued to someone else, or used with
 * another sort is rejected with the same safe 400, whatever the reason. Tokens don't expire:
 * a canvases page left open for days can still load its next page, and access is re-checked on
 * every query anyway.
 */

const MAX_TOKEN_LENGTH = 512;
const SIG_BYTES = 16;
const TOKEN_RE = /^[A-Za-z0-9_-]{1,480}\.[A-Za-z0-9_-]{22}$/;
const INFO = "drawtogether/project-list-cursor/v1";

export type ListCursor = { s: ApiSortKey; v: string | number; id: string };

const Payload = z
  .object({
    s: z.enum(API_SORTS),
    v: z.union([
      z.number().int().min(0).max(8.64e15), // epoch ms
      z.string().max(NAME_MAX),
    ]),
    id: z.string().regex(/^[a-f0-9]{24}$/),
  })
  .strict();

let cachedKey: { secret: string; key: Buffer } | undefined;

function key(): Buffer {
  const secret = process.env.AUTH_SECRET;
  if (!secret) throw new Error("AUTH_SECRET is not set");
  if (cachedKey?.secret !== secret) {
    cachedKey = { secret, key: Buffer.from(hkdfSync("sha256", secret, "", INFO, 32)) };
  }
  return cachedKey.key;
}

function sign(userId: string, payload: string): Buffer {
  return createHmac("sha256", key()).update(`${userId}.${payload}`).digest().subarray(0, SIG_BYTES);
}

function invalid(): ApiError {
  return ApiError.badRequest("Invalid page token");
}

export function encodeCursor(cursor: ListCursor, userId: string): string {
  const payload = Buffer.from(JSON.stringify(cursor)).toString("base64url");
  return `${payload}.${sign(userId, payload).toString("base64url")}`;
}

/** Verifies and decodes a page token for `sort` and `userId`; any problem → 400. */
export function decodeCursor(
  raw: string | undefined,
  sort: ApiSortKey,
  userId: string,
): ListCursor | null {
  if (raw === undefined || raw === "") return null;
  if (raw.length > MAX_TOKEN_LENGTH || !TOKEN_RE.test(raw)) throw invalid();

  const [payload, sig] = raw.split(".");
  const given = Buffer.from(sig, "base64url");
  const expected = sign(userId, payload);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw invalid();

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    throw invalid();
  }
  const result = Payload.safeParse(parsed);
  if (!result.success || result.data.s !== sort) throw invalid();
  // The value's type must match the sort field: a name for "name", a timestamp otherwise.
  if ((sort === "name") !== (typeof result.data.v === "string")) throw invalid();
  return result.data;
}
