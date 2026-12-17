import "server-only";
import { promisify } from "node:util";
import * as zlib from "node:zlib";
import { ApiError } from "@/lib/api/errors";
import { storedCodecWork } from "./codec-work";

/**
 * Lossless compression for canvas documents.
 *
 * Stored (MongoDB `canvasdocs`): the Yjs update, zstd level 3. Measured on canvases of 500 and
 * 3,000 strokes, zstd-3, brotli and gzip all shrink a canvas to ~65 %, but zstd encodes 4–8×
 * and decodes 2–4× faster (1.4 MB canvas: 3.7 ms to pack, 1 ms to unpack). Yjs's V2 format
 * saved < 0.5 % on top, so the stored bytes stay V1 and need no conversion. Brotli is the
 * fallback on a Node without zstd; the codec is stored with each document.
 *
 * On the wire: gzip, the one codec every browser can (de)compress natively (Compression/
 * DecompressionStream), both ways, marked with X-Body-Encoding.
 */
export type StoredCodec = "zstd" | "br";

const hasZstd = typeof zlib.zstdCompress === "function";
const zstdCompress = hasZstd ? promisify(zlib.zstdCompress) : null;
const zstdDecompress = hasZstd ? promisify(zlib.zstdDecompress) : null;
const brotliCompress = promisify(zlib.brotliCompress);
const brotliDecompress = promisify(zlib.brotliDecompress);
const gunzip = promisify(zlib.gunzip);
const gzip = promisify(zlib.gzip);

/** Small codec outputs can otherwise pin a full native output chunk per history row.
 * Use dedicated exact-size storage, independent of Node's version-dependent pool size
 * and interleaved native allocations. Keep large outputs as-is to avoid doubling
 * their live memory; this changes backing storage only, never the bytes or codec.
 */
function compactOutput(bytes: Buffer): Buffer {
  if (bytes.byteLength < 4096 && bytes.buffer.byteLength > bytes.byteLength * 2) {
    const compact = Buffer.allocUnsafeSlow(bytes.byteLength);
    bytes.copy(compact);
    return compact;
  }
  return bytes;
}

/** A canvas never unpacks to more than this (guards against compression bombs). */
export const MAX_CANVAS_RAW_BYTES = 64 * 1024 * 1024;

export async function packState(raw: Uint8Array): Promise<{ codec: StoredCodec; bytes: Buffer }> {
  return storedCodecWork(async () => {
    if (zstdCompress) {
      const bytes = await zstdCompress(raw, {
        params: { [zlib.constants.ZSTD_c_compressionLevel]: 3 },
      });
      return { codec: "zstd", bytes: compactOutput(bytes) };
    }
    const bytes = await brotliCompress(raw, {
      params: {
        [zlib.constants.BROTLI_PARAM_QUALITY]: 5,
        [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.byteLength,
      },
    });
    return { codec: "br", bytes: compactOutput(bytes) };
  });
}

export async function unpackState(codec: StoredCodec, bytes: Uint8Array): Promise<Uint8Array> {
  return storedCodecWork(async () => {
    const opts = { maxOutputLength: MAX_CANVAS_RAW_BYTES };
    if (codec === "zstd") {
      if (!zstdDecompress) throw new Error("This server can't read zstd canvases");
      return new Uint8Array(await zstdDecompress(bytes, opts));
    }
    return new Uint8Array(await brotliDecompress(bytes, opts));
  });
}

/** Request header a client sets when it gzipped the body (Content-Encoding isn't used on requests). */
export const BODY_ENCODING_HEADER = "X-Body-Encoding";

/** The request body as sent: gunzipped when the client compressed it, at most `maxRaw` bytes. */
export async function decodeBody(req: Request, bytes: Uint8Array, maxRaw: number) {
  const enc = req.headers.get(BODY_ENCODING_HEADER);
  if (!enc) return bytes;
  if (enc !== "gzip") throw ApiError.badRequest("Unsupported body encoding");
  try {
    return new Uint8Array(await gunzip(bytes, { maxOutputLength: maxRaw }));
  } catch (err) {
    if (err instanceof RangeError || (err as { code?: string }).code === "ERR_BUFFER_TOO_LARGE") {
      throw new ApiError(413, "PAYLOAD_TOO_LARGE", "This change is too large to save");
    }
    throw ApiError.badRequest("The body isn't valid gzip");
  }
}

/** Request header a client sets when it can gunzip a reply (DecompressionStream). */
export const ACCEPT_BODY_ENCODING_HEADER = "X-Accept-Body-Encoding";

/**
 * A binary response, gzipped when it's worth it and the client asked for it; the reply then
 * says so in X-Body-Encoding. (Not Content-Encoding: Next.js drops that header from route
 * handler responses, which would leave the browser with gzip bytes it doesn't decode.)
 */
export async function binaryResponse(req: Request, body: Uint8Array, headers: HeadersInit) {
  const h = new Headers(headers);
  h.set("Content-Type", "application/octet-stream");
  h.set("Vary", ACCEPT_BODY_ENCODING_HEADER);
  const accepts = req.headers.get(ACCEPT_BODY_ENCODING_HEADER) === "gzip";
  if (accepts && body.byteLength > 2048) {
    const packed = await gzip(body, { level: 4 });
    h.set(BODY_ENCODING_HEADER, "gzip");
    return new Response(new Uint8Array(packed), { headers: h });
  }
  return new Response(new Uint8Array(body), { headers: h });
}
