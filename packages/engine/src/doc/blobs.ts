import { blobHash } from "../core/hash";
import { LIMITS } from "./schema";
import type { BlobKind, BlobMime, BlobRef } from "./types";

/**
 * Content-addressed pixel blobs (doc §5). The hash is sha-256 of the encoded bytes, so the
 * same content is stored once. Bytes live outside the CRDT (IndexedDB `dt-blobs` here; the
 * server from Phase 6); the document holds only the small BlobRef (with the bytes inline when
 * ≤ 16 KiB).
 */
export interface BlobStore {
  /** Validates, hashes and stores the bytes; returns the hash and the ref to put in the doc. */
  put(bytes: Uint8Array, kind: BlobKind): Promise<{ hash: string; ref: BlobRef }>;
  get(hash: string): Promise<Uint8Array | null>;
  has(hash: string): Promise<boolean>;
}

export class BlobError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BlobError";
  }
}

/**
 * Reads type and dimensions from the header. PNG and lossless WebP for everything drawn;
 * lossy WebP too, for imported pictures (doc §5).
 */
export function sniffBlob(b: Uint8Array): { mime: BlobMime; w: number; h: number } {
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (b.length >= 24 && png.every((v, i) => b[i] === v)) {
    // First chunk must be IHDR: width and height are big-endian u32 at offsets 16 and 20.
    if (String.fromCharCode(b[12], b[13], b[14], b[15]) !== "IHDR")
      throw new BlobError("PNG without IHDR");
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    return { mime: "image/png", w: dv.getUint32(16), h: dv.getUint32(20) };
  }
  const tag = (o: number) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
  if (b.length >= 25 && tag(0) === "RIFF" && tag(8) === "WEBP") {
    // Lossy WebP (imported pictures only, doc §5): "VP8 " key frame, or "VP8X" with alpha.
    if (tag(12) === "VP8X" && b.length >= 30) {
      const w = (b[24] | (b[25] << 8) | (b[26] << 16)) + 1;
      const h = (b[27] | (b[28] << 8) | (b[29] << 16)) + 1;
      return { mime: "image/webp", w, h };
    }
    if (tag(12) === "VP8 " && b.length >= 30) {
      if (b[23] !== 0x9d || b[24] !== 0x01 || b[25] !== 0x2a)
        throw new BlobError("WebP without a key frame");
      return {
        mime: "image/webp",
        w: (b[26] | (b[27] << 8)) & 0x3fff,
        h: (b[28] | (b[29] << 8)) & 0x3fff,
      };
    }
    // Lossless WebP (simple format): "VP8L" chunk, signature 0x2f, then 14-bit width-1/height-1.
    if (tag(12) !== "VP8L" || b[20] !== 0x2f) throw new BlobError("unsupported WebP");
    const bits = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24);
    return { mime: "image/webp", w: (bits & 0x3fff) + 1, h: ((bits >>> 14) & 0x3fff) + 1 };
  }
  throw new BlobError("blob must be a PNG or WebP image");
}

/** Validates bytes and builds the ref; shared by every BlobStore implementation. */
export async function prepareBlob(
  bytes: Uint8Array,
  kind: BlobKind,
): Promise<{ hash: string; ref: BlobRef }> {
  if (bytes.byteLength === 0) throw new BlobError("empty blob");
  if (bytes.byteLength > LIMITS.blobBytes) throw new BlobError("blob is larger than 8 MiB");
  const { mime, w, h } = sniffBlob(bytes);
  if (w < 1 || h < 1 || w > LIMITS.canvasMax || h > LIMITS.canvasMax)
    throw new BlobError("blob dimensions out of range");
  const hash = await blobHash(bytes);
  const ref: BlobRef = { mime, w, h, bytes: bytes.byteLength, kind };
  if (bytes.byteLength <= LIMITS.inlineBlobBytes) ref.inline = bytes.slice();
  return { hash, ref };
}

/** In-memory store: tests, and the fallback when IndexedDB is unavailable. */
export class MemoryBlobStore implements BlobStore {
  private readonly map = new Map<string, Uint8Array>();

  async put(bytes: Uint8Array, kind: BlobKind) {
    const r = await prepareBlob(bytes, kind);
    if (!this.map.has(r.hash)) this.map.set(r.hash, bytes.slice());
    return r;
  }

  async get(hash: string) {
    return this.map.get(hash)?.slice() ?? null;
  }

  async has(hash: string) {
    return this.map.has(hash);
  }
}

export const BLOB_DB_NAME = "dt-blobs";
const STORE = "blobs";

const req = <T>(r: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });

const done = (tx: IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = tx.onabort = () => reject(tx.error ?? new BlobError("transaction aborted"));
  });

/** IndexedDB store (`dt-blobs`, shared across projects since content is addressed by hash). */
export class IndexedDbBlobStore implements BlobStore {
  private dbp: Promise<IDBDatabase> | null = null;

  constructor(private readonly idb: IDBFactory = indexedDB) {}

  private db(): Promise<IDBDatabase> {
    this.dbp ??= new Promise((resolve, reject) => {
      const open = this.idb.open(BLOB_DB_NAME, 1);
      open.onupgradeneeded = () => open.result.createObjectStore(STORE);
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
      open.onblocked = () => reject(new BlobError("blob database is blocked by another tab"));
    });
    return this.dbp;
  }

  async put(bytes: Uint8Array, kind: BlobKind) {
    const r = await prepareBlob(bytes, kind);
    const db = await this.db();
    const tx = db.transaction(STORE, "readwrite");
    const store = tx.objectStore(STORE);
    const exists = (await req(store.getKey(r.hash))) !== undefined;
    if (!exists) store.put(bytes.slice(), r.hash);
    await done(tx); // resolves only once the write is committed
    return r;
  }

  async get(hash: string) {
    const db = await this.db();
    const v = await req(db.transaction(STORE, "readonly").objectStore(STORE).get(hash));
    return v instanceof Uint8Array ? v : v ? new Uint8Array(v as ArrayBuffer) : null;
  }

  async has(hash: string) {
    const db = await this.db();
    return (
      (await req(db.transaction(STORE, "readonly").objectStore(STORE).getKey(hash))) !== undefined
    );
  }

  close() {
    void this.dbp?.then((db) => db.close()).catch(() => {});
    this.dbp = null;
  }
}
