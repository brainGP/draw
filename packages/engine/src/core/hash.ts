import { toBase64Url, toHex } from "./encoding";

/** SHA-256 via WebCrypto (browsers, workers and Node ≥ 20 all expose `crypto.subtle`). */
export async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  // Copy into a fresh ArrayBuffer-backed view so SharedArrayBuffer views are never passed in.
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  return new Uint8Array(digest);
}

/** Blob hash (doc §5): sha-256 of the encoded bytes as 64 lowercase hex chars. */
export async function blobHash(bytes: Uint8Array): Promise<string> {
  return toHex(await sha256(bytes));
}

/** Brush hash (doc §3): first 16 bytes of sha-256, base64url (22 chars). */
export async function shortHash(text: string): Promise<string> {
  const full = await sha256(new TextEncoder().encode(text));
  return toBase64Url(full.subarray(0, 16));
}

export const BLOB_HASH_RE = /^[0-9a-f]{64}$/;
export const BRUSH_HASH_RE = /^[A-Za-z0-9_-]{22}$/;
