import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import mongoose, { Types } from "mongoose";
import { ApiError } from "@/lib/api/errors";
import {
  createProject,
  deleteProject,
  duplicateProject,
  getProject,
  openThumbnail,
  purgeProject,
  restoreProject,
  setThumbnail,
  sweepThumbnails,
  THUMBNAIL_GC_GRACE_MS,
} from "@/lib/projects/service";
import { storage } from "@/lib/storage";
import { Project } from "@/models/Project";
import { makeUser, PNG_BYTES, startReplSet, WEBP_BYTES } from "./helpers/replset";

/**
 * F1: thumbnail replacement and permanent deletion are safe under concurrency; no orphans,
 * no dangling references, no 500s. F7: trashed thumbnails are owner-only. D5: duplicates
 * don't inherit (possibly artwork-bearing) thumbnails.
 */

let db: Awaited<ReturnType<typeof startReplSet>>;
beforeAll(async () => (db = await startReplSet("thumbnail_test")));
afterAll(async () => db?.stop());
beforeEach(async () => db.reset());
afterEach(() => vi.restoreAllMocks());

const input = (name = "Canvas") => ({ name, canvasWidth: 800, canvasHeight: 600 });

async function share(projectId: string, userId: string, role: "editor" | "viewer") {
  await Project.updateOne(
    { _id: projectId },
    { $push: { collaborators: { userId, role, addedBy: new Types.ObjectId() } } },
  );
}

/** A distinct valid PNG per call (same signature, different trailing bytes → different file). */
let n = 0;
const png = () => {
  const b = new Uint8Array(PNG_BYTES.byteLength + 8);
  b.set(PNG_BYTES);
  new DataView(b.buffer).setFloat64(PNG_BYTES.byteLength, ++n);
  return b;
};

async function filesOf(projectId: string) {
  return (await storage.listByProject("thumbnails", projectId)).map((f) => f.id).sort();
}

/** Global invariant: every referenced file exists, and every file is referenced. */
async function expectNoOrphansOrDanglingRefs() {
  const projects = await Project.find({}).select({ thumbnailFileId: 1 }).lean();
  const referenced = new Set<string>();
  for (const p of projects) {
    if (!p.thumbnailFileId) continue;
    const id = p.thumbnailFileId.toString();
    referenced.add(id);
    expect(
      await storage.stat("thumbnails", id),
      `project ${p._id} references ${id}`,
    ).not.toBeNull();
  }
  const all = await mongoose.connection.db!.collection("thumbnails.files").find({}).toArray();
  for (const f of all) expect(referenced.has(f._id.toString()), `orphan ${f._id}`).toBe(true);
  expect(
    await mongoose.connection.db!.collection("thumbnails.chunks").countDocuments({
      files_id: { $nin: all.map((f) => f._id) },
    }),
  ).toBe(0);
}

function statusOf(r: PromiseSettledResult<unknown>) {
  if (r.status === "fulfilled") return 200;
  expect(r.reason, String(r.reason)).toBeInstanceOf(ApiError); // never an unexpected 500
  return (r.reason as ApiError).status;
}

describe("F1: concurrent thumbnail uploads", () => {
  it("leaves exactly one file, referenced by the project, after many simultaneous uploads", async () => {
    const ada = await makeUser("Ada");
    const p = await createProject(ada, input());
    const results = await Promise.allSettled(
      Array.from({ length: 12 }, () => setThumbnail(ada, p.id, png())),
    );
    expect(results.map(statusOf)).toEqual(Array(12).fill(200));

    const files = await filesOf(p.id);
    expect(files).toHaveLength(1);
    const ref = (await Project.findById(p.id).lean())!.thumbnailFileId!.toString();
    expect(files).toEqual([ref]);
    // The served thumbnail is the referenced one.
    const { stat } = await openThumbnail(ada, p.id);
    expect(stat.id).toBe(ref);
    await expectNoOrphansOrDanglingRefs();
  });

  it("replacement deletes the previous file; the sweep removes old leftovers but not fresh ones", async () => {
    const ada = await makeUser("Ada");
    const p = await createProject(ada, input());
    await setThumbnail(ada, p.id, png());
    const first = (await filesOf(p.id))[0];
    await setThumbnail(ada, p.id, png());
    const [second] = await filesOf(p.id);
    expect(second).not.toBe(first);
    expect(await storage.stat("thumbnails", first)).toBeNull();

    // Simulate leftovers from a crash: one old, one within the grace period (could be an
    // upload in flight). Neither is referenced.
    const old = await storage.put("thumbnails", png(), {
      projectId: p.id,
      createdBy: ada,
      contentType: "image/png",
    });
    const fresh = await storage.put("thumbnails", png(), {
      projectId: p.id,
      createdBy: ada,
      contentType: "image/png",
    });
    await mongoose.connection
      .db!.collection("thumbnails.files")
      .updateOne(
        { _id: new Types.ObjectId(old.id) },
        { $set: { uploadDate: new Date(Date.now() - THUMBNAIL_GC_GRACE_MS - 60_000) } },
      );
    // Make the current file old too: it must never be swept, however old it is.
    await mongoose.connection
      .db!.collection("thumbnails.files")
      .updateOne(
        { _id: new Types.ObjectId(second) },
        { $set: { uploadDate: new Date(Date.now() - 24 * 3600_000) } },
      );

    expect(await sweepThumbnails(p.id)).toBe(1);
    expect(await storage.stat("thumbnails", old.id)).toBeNull();
    expect(await storage.stat("thumbnails", fresh.id)).not.toBeNull(); // in grace period
    expect(await storage.stat("thumbnails", second)).not.toBeNull(); // still referenced

    // After the grace period the fresh leftover goes too, and the reference stays valid.
    const later = new Date(Date.now() + THUMBNAIL_GC_GRACE_MS + 60_000);
    expect(await sweepThumbnails(p.id, later)).toBe(1);
    expect(await filesOf(p.id)).toEqual([second]);
    await expectNoOrphansOrDanglingRefs();
  });

  it("cleans up its own file when the reference update fails", async () => {
    const ada = await makeUser("Ada");
    const p = await createProject(ada, input());
    await setThumbnail(ada, p.id, png());
    const before = await filesOf(p.id);

    vi.spyOn(Project, "findOneAndUpdate").mockImplementationOnce(() => {
      throw new Error("simulated database failure");
    });
    await expect(setThumbnail(ada, p.id, png())).rejects.toThrow("simulated database failure");

    expect(await filesOf(p.id)).toEqual(before); // new file removed, old one untouched
    await expectNoOrphansOrDanglingRefs();
  });

  it("stores nothing when the upload is rejected (bad type, empty, oversized)", async () => {
    const ada = await makeUser("Ada");
    const p = await createProject(ada, input());
    for (const bytes of [
      new TextEncoder().encode("<svg/>"),
      new Uint8Array(0),
      new Uint8Array(300 * 1024).fill(1),
    ]) {
      await expect(setThumbnail(ada, p.id, bytes)).rejects.toBeInstanceOf(ApiError);
    }
    // A body reader that fails mid-way (e.g. the client disconnects) stores nothing either.
    await expect(
      setThumbnail(ada, p.id, async () => {
        throw new ApiError(413, "PAYLOAD_TOO_LARGE", "too large");
      }),
    ).rejects.toMatchObject({ status: 413 });
    expect(await filesOf(p.id)).toEqual([]);
  });
});

describe("F1: uploads racing deletion and permanent deletion", () => {
  it("an upload whose project is trashed mid-request returns 404 and leaves no file", async () => {
    const ada = await makeUser("Ada");
    const p = await createProject(ada, input());
    await setThumbnail(ada, p.id, png());
    const kept = await filesOf(p.id);

    // The body source runs after authorization: trash the project at exactly that moment.
    const err = await setThumbnail(ada, p.id, async () => {
      await deleteProject(ada, p.id);
      return png();
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(404);
    expect(await filesOf(p.id)).toEqual(kept);
    await expectNoOrphansOrDanglingRefs();
  });

  it("an upload whose project is purged mid-request returns 404 (not 500) and leaves nothing", async () => {
    const ada = await makeUser("Ada");
    const p = await createProject(ada, input());
    await setThumbnail(ada, p.id, png());

    const err = await setThumbnail(ada, p.id, async () => {
      await deleteProject(ada, p.id);
      await purgeProject(ada, p.id);
      return png();
    }).catch((e: unknown) => e);
    expect((err as ApiError).status).toBe(404);
    expect(await Project.countDocuments({ _id: p.id })).toBe(0);
    expect(await filesOf(p.id)).toEqual([]);
    await expectNoOrphansOrDanglingRefs();
  });

  it("many uploads concurrent with delete + purge: only 200/404/409, nothing left behind", async () => {
    for (let round = 0; round < 5; round++) {
      await db.reset();
      const ada = await makeUser("Ada");
      const p = await createProject(ada, input());
      await setThumbnail(ada, p.id, png());
      const uploads = Array.from({ length: 8 }, () => setThumbnail(ada, p.id, png()));
      const removal = (async () => {
        await deleteProject(ada, p.id);
        await purgeProject(ada, p.id);
      })();
      const results = await Promise.allSettled([...uploads, removal]);
      for (const r of results) expect([200, 404, 409]).toContain(statusOf(r));

      expect(await Project.countDocuments({ _id: p.id })).toBe(0);
      expect(await filesOf(p.id)).toEqual([]);
      await expectNoOrphansOrDanglingRefs();
    }
  });

  it("concurrent purges are idempotent", async () => {
    const ada = await makeUser("Ada");
    const p = await createProject(ada, input());
    await setThumbnail(ada, p.id, WEBP_BYTES);
    await deleteProject(ada, p.id);
    const results = await Promise.allSettled([
      purgeProject(ada, p.id),
      purgeProject(ada, p.id),
      purgeProject(ada, p.id),
    ]);
    for (const r of results) expect([200, 404]).toContain(statusOf(r));
    expect(await filesOf(p.id)).toEqual([]);
    await expectNoOrphansOrDanglingRefs();
  });
});

describe("F7: trashed project thumbnails are owner-only", () => {
  it("collaborators lose thumbnail access while the project is in the owner's trash", async () => {
    const ada = await makeUser("Ada");
    const ed = await makeUser("Ed");
    const vi_ = await makeUser("Vi");
    const p = await createProject(ada, input());
    await share(p.id, ed, "editor");
    await share(p.id, vi_, "viewer");
    await setThumbnail(ada, p.id, png());
    await expect(openThumbnail(vi_, p.id)).resolves.toBeTruthy();

    await deleteProject(ada, p.id);
    await expect(openThumbnail(ada, p.id)).resolves.toBeTruthy(); // owner sees their trash
    for (const who of [ed, vi_]) {
      await expect(openThumbnail(who, p.id)).rejects.toMatchObject({ status: 404 });
      await expect(getProject(who, p.id)).rejects.toMatchObject({ status: 404 });
    }

    await restoreProject(ada, p.id);
    await expect(openThumbnail(vi_, p.id)).resolves.toBeTruthy();
  });
});

describe("D5: duplicate does not copy thumbnails", () => {
  it("a duplicate starts without the source's thumbnail and has no files", async () => {
    const ada = await makeUser("Ada");
    const src = await createProject(ada, input("Painted"));
    await setThumbnail(ada, src.id, png()); // stands in for a thumbnail showing artwork
    const copy = await duplicateProject(ada, src.id, undefined);

    expect(copy.thumbnailUrl).toBeNull();
    expect((await Project.findById(copy.id).lean())!.thumbnailFileId).toBeNull();
    expect(await filesOf(copy.id)).toEqual([]);
    await expect(openThumbnail(ada, copy.id)).rejects.toMatchObject({ status: 404 });
    // The source keeps its own thumbnail.
    expect(await filesOf(src.id)).toHaveLength(1);
    await expectNoOrphansOrDanglingRefs();
  });
});
