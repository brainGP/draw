import { ApiError } from "./errors";

export function payloadTooLarge(message = "Request body is too large") {
  return new ApiError(413, "PAYLOAD_TOO_LARGE", message);
}

/**
 * Reads a request body while enforcing `maxBytes` *as the bytes arrive*.
 *
 * `Content-Length` is only used to reject early: a declared size over the limit fails
 * before anything is read, and a malformed header is a 400. It is never trusted to bound
 * memory. A missing header (chunked upload) or a header smaller than the real body is
 * caught by the byte counter, which cancels the stream as soon as the limit is exceeded,
 * so at most `maxBytes` plus one chunk is ever held in memory.
 */
export async function readBodyLimited(req: Request, maxBytes: number): Promise<Uint8Array> {
  const declared = req.headers.get("content-length");
  if (declared !== null) {
    if (!/^\d{1,15}$/.test(declared.trim())) {
      throw ApiError.badRequest("Invalid Content-Length header");
    }
    if (Number(declared) > maxBytes) throw payloadTooLarge();
  }
  if (!req.body) return new Uint8Array(0);

  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw payloadTooLarge();
    }
    chunks.push(value);
  }
  if (chunks.length === 1) return chunks[0];
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}
