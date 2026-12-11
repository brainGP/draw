import "server-only";
import { connectDB } from "@/lib/db/connect";
import { createGridFSStorage } from "./gridfs";

export type { BinaryStorage, StorageBucket, StoredFile, StoredFileMeta } from "./types";

/** App-wide storage instance (GridFS on the app's own database). */
export const storage = createGridFSStorage(async () => (await connectDB()).connection);
