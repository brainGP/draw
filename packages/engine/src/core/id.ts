import { toBase64Url } from "./encoding";

/** 96-bit random id as 16 base64url chars (doc §4.1): unique across clients without coordination. */
export function newId(): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(12)));
}

export const ID_RE = /^[A-Za-z0-9_-]{16}$/;
