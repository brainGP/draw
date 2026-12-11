/**
 * Binary storage abstraction (docs/TECHNICAL_DECISIONS.md ADR-005).
 *
 * Used by project thumbnails (Phase 2); patches and checkpoints arrive in Phases 5–6.
 * Keeping all access behind this interface makes a later move to S3/R2 a single adapter swap.
 *
 * Files are immutable. `put` either stores the whole file or nothing (a failed write is
 * aborted and its chunks removed). `delete` is idempotent.
 */
export const STORAGE_BUCKETS = ["thumbnails", "patches", "checkpoints", "docstates"] as const;
export type StorageBucket = (typeof STORAGE_BUCKETS)[number];

export type StoredFileMeta = {
  /** Owning project. Every read is authorized against membership of this project. */
  projectId: string;
  kind: StorageBucket;
  createdBy: string;
  contentType: string;
  sha256: string;
};

export type StoredFile = {
  id: string;
  bucket: StorageBucket;
  length: number;
  uploadDate: Date;
  metadata: StoredFileMeta;
};

export interface BinaryStorage {
  put(
    bucket: StorageBucket,
    data: Uint8Array,
    meta: Omit<StoredFileMeta, "sha256" | "kind">,
  ): Promise<StoredFile>;
  stat(bucket: StorageBucket, id: string): Promise<StoredFile | null>;
  /** Web stream of the file bytes, or null if it does not exist. */
  open(bucket: StorageBucket, id: string): Promise<ReadableStream<Uint8Array> | null>;
  delete(bucket: StorageBucket, id: string): Promise<void>;
  /** Files belonging to a project, optionally only those uploaded before a time (for GC). */
  listByProject(
    bucket: StorageBucket,
    projectId: string,
    options?: { uploadedBefore?: Date },
  ): Promise<StoredFile[]>;
}
