import type { BlobStore } from "../doc/blobs";
import type { BlobRef } from "../doc/types";
import { decodePng, PngError, type DecodedImage } from "../raster/png";

/**
 * Decoded patch pixels, keyed by blob hash (content-addressed, so entries never go stale).
 * Bytes come from the BlobRef's inline copy or the BlobStore. Decoding uses the engine's own PNG
 * decoder so every client gets identical straight RGBA (see raster/png.ts).
 *
 * LRU by decoded bytes. In M2 decoding runs on the calling thread; the raster worker pool
 * (Engine §4.1) takes it over later.
 */
export type PatchState =
  | { state: "ready"; image: DecodedImage }
  | { state: "loading" }
  | { state: "missing" } // the BlobStore doesn't have the bytes (yet)
  | { state: "error"; message: string };

export class PatchCache {
  private readonly ready = new Map<string, DecodedImage>(); // insertion order = LRU order
  private readonly status = new Map<string, PatchState>();
  private bytes = 0;
  decodes = 0;

  constructor(
    private readonly blobs: BlobStore | null,
    private readonly refOf: (hash: string) => BlobRef | undefined,
    private readonly onLoaded: (hash: string) => void,
    readonly budgetBytes = 256 * 1024 * 1024,
    /** Decoder for formats other than PNG (WebP); without it they report an error. */
    private readonly decodeOther?: (bytes: Uint8Array, mime: string) => Promise<DecodedImage>,
  ) {}

  /** Decoded pixels of a blob if they are in memory (no load is started). */
  peek(hash: string): DecodedImage | null {
    return this.ready.get(hash) ?? null;
  }

  get residentBytes() {
    return this.bytes;
  }

  /** Returns the current state, starting a load when nothing is known yet. */
  get(hash: string): PatchState {
    const img = this.ready.get(hash);
    if (img) {
      this.ready.delete(hash); // refresh LRU position
      this.ready.set(hash, img);
      return { state: "ready", image: img };
    }
    const s = this.status.get(hash);
    if (s && s.state !== "ready") return s;
    this.status.set(hash, { state: "loading" });
    void this.load(hash);
    return { state: "loading" };
  }

  /** Pending loads (for "idle" detection). */
  get loading(): number {
    let n = 0;
    for (const s of this.status.values()) if (s.state === "loading") n++;
    return n;
  }

  private async load(hash: string) {
    let next: PatchState;
    try {
      const ref = this.refOf(hash);
      const bytes = ref?.inline ?? (this.blobs ? await this.blobs.get(hash) : null);
      if (!bytes) next = { state: "missing" };
      else if (ref && ref.mime !== "image/png") {
        if (!this.decodeOther)
          next = { state: "error", message: `${ref.mime} patches are not decoded here` };
        else {
          const image = await this.decodeOther(bytes, ref.mime);
          if (image.w !== ref.w || image.h !== ref.h) throw new Error("decoded size differs");
          this.decodes++;
          next = { state: "ready", image };
        }
      } else {
        const image = await decodePng(bytes);
        this.decodes++;
        next = { state: "ready", image };
      }
    } catch (err) {
      next = { state: "error", message: err instanceof PngError ? err.message : String(err) };
    }
    if (next.state === "ready") {
      this.ready.set(hash, next.image);
      this.status.delete(hash);
      this.bytes += next.image.rgba.byteLength;
      this.trim(hash);
    } else {
      this.status.set(hash, next);
    }
    this.onLoaded(hash);
  }

  private trim(keep: string) {
    for (const [h, img] of this.ready) {
      if (this.bytes <= this.budgetBytes) break;
      if (h === keep) continue;
      this.ready.delete(h);
      this.bytes -= img.rgba.byteLength;
    }
  }

  /** Lets a missing blob be fetched again (e.g. after it was stored). */
  retry(hash: string) {
    if (this.status.get(hash)?.state !== "loading") this.status.delete(hash);
  }
}
