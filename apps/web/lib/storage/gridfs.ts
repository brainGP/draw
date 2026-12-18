import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { mongo, Types, type Connection } from "mongoose";
import { errorSummary } from "@/lib/log/error-summary";
import type { BinaryStorage, StorageBucket, StoredFile, StoredFileMeta } from "./types";

type GridFSDoc = {
  _id: Types.ObjectId;
  length: number;
  uploadDate: Date;
  metadata?: StoredFileMeta;
};

/**
 * GridFS implementation of BinaryStorage. Files are immutable: a new version
 * is a new id, which keeps HTTP caching (ETag = sha256) simple.
 */
export function createGridFSStorage(getConnection: () => Promise<Connection>): BinaryStorage {
  const buckets = new Map<StorageBucket, mongo.GridFSBucket>();
  const indexed = new Map<StorageBucket, Promise<unknown>>();

  async function bucketFor(name: StorageBucket) {
    const conn = await getConnection();
    let b = buckets.get(name);
    if (!b) {
      b = new mongo.GridFSBucket(conn.db!, { bucketName: name });
      buckets.set(name, b);
    }
    // Like the driver's own lazy GridFS indexes: one small, idempotent index per bucket so
    // per-project lookups (garbage collection) never scan the files collection.
    if (!indexed.has(name)) {
      const p = conn
        .db!.collection(`${name}.files`)
        .createIndex({ "metadata.projectId": 1, uploadDate: 1 }, { name: "projectId_uploadDate" })
        .catch((err: unknown) => {
          indexed.delete(name); // retry next time; lookups still work without it
          console.error(
            JSON.stringify({ level: "warn", msg: "gridfs index", err: errorSummary(err) }),
          );
        });
      indexed.set(name, p);
    }
    return b;
  }

  const toId = (id: string) => (Types.ObjectId.isValid(id) ? new Types.ObjectId(id) : null);
  const toFile = (bucket: StorageBucket, d: GridFSDoc): StoredFile => ({
    id: d._id.toString(),
    bucket,
    length: d.length,
    uploadDate: d.uploadDate,
    metadata: d.metadata as StoredFileMeta,
  });

  return {
    async put(bucket, data, meta) {
      const b = await bucketFor(bucket);
      const metadata: StoredFileMeta = {
        ...meta,
        kind: bucket,
        sha256: createHash("sha256").update(data).digest("hex"),
      };
      const upload = b.openUploadStream(metadata.sha256, { metadata });
      try {
        await new Promise<void>((resolve, reject) => {
          upload.once("finish", resolve);
          upload.once("error", reject);
          // A Buffer view over the same memory: no copy.
          upload.end(Buffer.from(data.buffer, data.byteOffset, data.byteLength));
        });
      } catch (err) {
        // Remove any chunks already written so a failed write leaves no partial file.
        await upload.abort().catch(() => {});
        throw err;
      }
      return {
        id: upload.id.toString(),
        bucket,
        length: data.byteLength,
        uploadDate: new Date(),
        metadata,
      };
    },

    async stat(bucket, id) {
      const _id = toId(id);
      if (!_id) return null;
      const b = await bucketFor(bucket);
      const [doc] = (await b.find({ _id }).limit(1).toArray()) as unknown as GridFSDoc[];
      return doc ? toFile(bucket, doc) : null;
    },

    async open(bucket, id) {
      const file = await this.stat(bucket, id);
      if (!file) return null;
      const b = await bucketFor(bucket);
      const nodeStream = b.openDownloadStream(new Types.ObjectId(file.id));
      return Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>;
    },

    async delete(bucket, id) {
      const _id = toId(id);
      if (!_id) return;
      const b = await bucketFor(bucket);
      await b.delete(_id).catch((err: unknown) => {
        // Deleting a missing file is a no-op for callers.
        if (!(err instanceof Error && /not found/i.test(err.message))) throw err;
      });
    },

    async listByProject(bucket, projectId, options = {}) {
      const b = await bucketFor(bucket);
      const filter: Record<string, unknown> = { "metadata.projectId": projectId };
      if (options.uploadedBefore) filter.uploadDate = { $lt: options.uploadedBefore };
      const docs = (await b.find(filter).toArray()) as unknown as GridFSDoc[];
      return docs.map((d) => toFile(bucket, d));
    },
  };
}
