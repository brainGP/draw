import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createGridFSStorage } from "@/lib/storage/gridfs";
import { startMemoryMongo } from "./helpers/mongo";

let mongo: Awaited<ReturnType<typeof startMemoryMongo>>;
beforeAll(async () => {
  mongo = await startMemoryMongo();
});
afterAll(async () => mongo?.stop());

async function readAll(stream: ReadableStream<Uint8Array>) {
  const chunks: Uint8Array[] = [];
  for await (const c of stream as unknown as AsyncIterable<Uint8Array>) chunks.push(c);
  return Buffer.concat(chunks);
}

describe("GridFS storage interface", () => {
  it("stores, stats, streams and deletes immutable files", async () => {
    const storage = createGridFSStorage(async () => mongo.connection);
    const bytes = new TextEncoder().encode("hello drawtogether");
    const file = await storage.put("thumbnails", bytes, {
      projectId: "p1",
      createdBy: "u1",
      contentType: "image/webp",
    });
    expect(file.metadata.sha256).toHaveLength(64);
    expect(file.metadata.kind).toBe("thumbnails");

    const stat = await storage.stat("thumbnails", file.id);
    expect(stat?.length).toBe(bytes.byteLength);
    expect(stat?.metadata.projectId).toBe("p1");

    const stream = await storage.open("thumbnails", file.id);
    expect((await readAll(stream!)).toString()).toBe("hello drawtogether");

    await storage.delete("thumbnails", file.id);
    expect(await storage.stat("thumbnails", file.id)).toBeNull();
    await expect(storage.delete("thumbnails", file.id)).resolves.toBeUndefined();
    expect(await storage.open("thumbnails", "bogus")).toBeNull();
  });
});
