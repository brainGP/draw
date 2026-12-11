import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { mongo, Types, type Connection } from "mongoose";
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

  async function bucketFor(name: StorageBucket) {
    const conn = await getConnection();
    let b = buckets.get(name);
    if (!b) {
      b = new mongo.GridFSBucket(conn.db!, { bucketName: name });
      buckets.set(name, b);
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
      await new Promise<void>((resolve, reject) => {
        Readable.from([Buffer.from(data)])
          .pipe(upload)
          .on("finish", resolve)
          .on("error", reject);
      });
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
  };
}
