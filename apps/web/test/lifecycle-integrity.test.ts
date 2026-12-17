import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import mongoose, { Types, trusted } from "mongoose";
import * as engine from "@drawtogether/engine";
import * as canvas from "@/lib/sync/canvas-store";
import { packState } from "@/lib/sync/codec";
import {
  createProject,
  deleteProject,
  deleteProjectForGood,
  duplicateProject,
  retryProjectDeletion,
} from "@/lib/projects/service";
import { deleteAccount } from "@/lib/users/delete-account";
import { createRoom } from "@/lib/rooms/service";
import * as projects from "@/lib/projects/service";
import { runMaintenance } from "@/lib/maintenance/run";
import { storage } from "@/lib/storage";
import { Project } from "@/models/Project";
import { CanvasDoc } from "@/models/CanvasDoc";
import { CanvasUpdate } from "@/models/CanvasUpdate";
import { Job } from "@/models/Job";
import { User } from "@/models/User";
import { Account } from "@/models/Account";
import { Session } from "@/models/Session";
import { ProjectOpen } from "@/models/ProjectOpen";
import { Room } from "@/models/Room";
import { canvasFixture, makeUser, PNG_BYTES, startReplSet } from "./helpers/replset";

let db: Awaited<ReturnType<typeof startReplSet>>;
beforeAll(async () => {
  db = await startReplSet("c2_lifecycle_integrity");
});
beforeEach(async () => db.reset());
afterEach(() => vi.restoreAllMocks());
afterAll(async () => db?.stop());
const old = () => new Date(Date.now() - 40 * 86400_000);
const maintain = (batch = 1) => runMaintenance({ dataEpoch: new Date(0), batch });

it("an old maintenance runner cannot release a successor's lease", async () => {
  const successor = new Date(Date.now() + 20 * 60_000);
  const list = projects.pendingProjectDeletions;
  vi.spyOn(projects, "pendingProjectDeletions").mockImplementationOnce(async (after, limit) => {
    // Deterministic handoff after lease acquisition, before this runner's finally.
    await Job.updateOne({ _id: "maintenance" }, { $set: { leaseUntil: successor } });
    return list(after, limit);
  });
  await maintain();
  expect((await Job.findById("maintenance").lean())?.leaseUntil).toEqual(successor);
});
async function fixture(room = true) {
  const user = await makeUser("Lifecycle", 0);
  const p = await createProject(user, { name: "Lifecycle", canvasWidth: 800, canvasHeight: 600 });
  const id = new Types.ObjectId(p.id),
    ownerId = new Types.ObjectId(user),
    roomId = new Types.ObjectId();
  if (room)
    await Project.updateOne(
      { _id: id },
      { $set: { roomId, updatedAt: old() } },
      { timestamps: false },
    );
  const doc = engine.createDocStore();
  doc.initialize(
    { width: 800, height: 600, background: { color: 0xffffff, transparent: false }, createdAt: 0 },
    { name: "Layer 1", createdBy: user },
  );
  const append = (update: Uint8Array) =>
    canvas.appendRoomUpdate({ projectId: id, ownerId, roomId, userId: user, update, opIds: [] });
  if (room) await append(doc.encodeDiff());
  const draw = () => {
    const sv = doc.encodeStateVector();
    doc.transact("local", (tx) =>
      tx.addOp(doc.layerIds()[0], engine.lassoFillOp([0, 0, 20, 0, 20, 20], 0, user)!),
    );
    return doc.encodeDiff(sv);
  };
  return { user, id, ownerId, roomId, doc, append, draw };
}

it("rechecks an old empty classification after a concurrent append, preserving rows and quota", async () => {
  const f = await fixture();
  const original = canvas.roomCanvasCleanupStatus;
  vi.spyOn(canvas, "roomCanvasCleanupStatus").mockImplementationOnce(async (id) => {
    const status = await original(id);
    expect(status).toBe("empty");
    await f.append(f.draw());
    return status;
  });
  const ids = await CanvasUpdate.find({ projectId: f.id }).distinct("_id");
  const result = await maintain();
  expect(result.errors).toBe(0);
  expect(result.emptyCanvasesDeleted).toBe(0);
  expect(await Project.exists({ _id: f.id })).not.toBeNull();
  expect(await CanvasUpdate.countDocuments({ projectId: f.id })).toBe(2);
  expect(await CanvasUpdate.countDocuments({ _id: trusted({ $in: ids }) })).toBe(1);
  expect((await User.findById(f.user).lean())?.projectCount).toBe(1);
  await maintain();
  expect(await Project.exists({ _id: f.id })).not.toBeNull();
  f.doc.destroy();
  f.doc.doc.destroy();
});

it("a deletion holding the owner gate rejects a waiting append without orphan history", async () => {
  const f = await fixture();
  let entered!: () => void, release!: () => void;
  const ready = new Promise<void>((r) => (entered = r)),
    unblock = new Promise<void>((r) => (release = r));
  const original = canvas.canvasCleanupStatus;
  vi.spyOn(canvas, "canvasCleanupStatus").mockImplementationOnce(async (id) => {
    entered();
    await unblock;
    return original(id);
  });
  const deletion = deleteProjectForGood({ _id: f.id }, "empty-room");
  await ready;
  const results = Promise.allSettled([deletion, f.append(f.draw())]);
  release();
  const [d, a] = await results;
  expect(d).toMatchObject({ status: "fulfilled", value: true });
  expect(a).toMatchObject({ status: "rejected", reason: { status: 404 } });
  expect(await CanvasUpdate.countDocuments({ projectId: f.id })).toBe(0);
  expect(await Project.exists({ _id: f.id })).toBeNull();
  f.doc.destroy();
  f.doc.doc.destroy();
});

it("a stale solo save cannot resurrect a permanently deleted canvas", async () => {
  const f = await fixture(false);
  await deleteProjectForGood({ _id: f.id });
  await expect(
    canvas.saveSoloState({
      projectId: f.id,
      ownerId: f.ownerId,
      userId: f.user,
      update: f.doc.encodeDiff(),
    }),
  ).rejects.toMatchObject({ status: 404 });
  expect(await CanvasDoc.exists({ _id: f.id })).toBeNull();
  f.doc.destroy();
  f.doc.doc.destroy();
});

it("an open authorized before purge cannot recreate orphan project activity", async () => {
  const f = await fixture(false);
  let entered!: () => void, release!: () => void;
  const ready = new Promise<void>((r) => (entered = r)),
    unblock = new Promise<void>((r) => (release = r));
  const read = Project.findById.bind(Project);
  vi.spyOn(Project, "findById").mockImplementationOnce((...args) => {
    const query = read(...args),
      exec = query.exec.bind(query);
    query.exec = async () => {
      const stale = await exec();
      entered();
      await unblock;
      return stale;
    };
    return query;
  });
  const opening = projects.markOpened(f.user, f.id.toString());
  const outcome = opening.then(
    () => null,
    (error) => error,
  );
  await ready;
  await deleteProjectForGood({ _id: f.id });
  release();
  expect(await outcome).toMatchObject({ status: 404 });
  expect(await ProjectOpen.countDocuments({ projectId: f.id })).toBe(0);
  f.doc.destroy();
  f.doc.doc.destroy();
});

it("keeps a durable retry after related-data failure and finishes idempotently", async () => {
  const f = await fixture();
  const file = await storage.put("thumbnails", PNG_BYTES, {
    projectId: f.id.toString(),
    createdBy: f.user,
    contentType: "image/png",
  });
  vi.spyOn(storage, "listByProject").mockRejectedValueOnce(new Error("temporary file failure"));
  await expect(deleteProjectForGood({ _id: f.id })).rejects.toThrow("temporary file failure");
  expect(await Project.exists({ _id: f.id })).toBeNull();
  expect(await Job.exists({ _id: "project-delete:" + f.id })).not.toBeNull();
  expect(await storage.stat("thumbnails", file.id)).not.toBeNull();
  expect((await maintain()).errors).toBe(0);
  expect(await storage.stat("thumbnails", file.id)).toBeNull();
  expect(await ProjectOpen.countDocuments({ projectId: f.id })).toBe(0);
  expect(await CanvasUpdate.countDocuments({ projectId: f.id })).toBe(0);
  expect(await Job.exists({ _id: "project-delete:" + f.id })).toBeNull();
  await retryProjectDeletion(f.id);
  expect((await User.findById(f.user).lean())?.projectCount).toBe(0);
  f.doc.destroy();
  f.doc.doc.destroy();
});

it("retries GridFS chunks after file metadata was deleted before a failure", async () => {
  const f = await fixture();
  const file = await storage.put("thumbnails", PNG_BYTES, {
    projectId: f.id.toString(),
    createdBy: f.user,
    contentType: "image/png",
  });
  const files = mongoose.connection.db!.collection("thumbnails.files");
  const chunks = mongoose.connection.db!.collection("thumbnails.chunks");
  vi.spyOn(storage, "delete").mockImplementationOnce(async () => {
    await files.deleteOne({ _id: new Types.ObjectId(file.id) });
    throw new Error("interrupted before chunk deletion");
  });
  await expect(deleteProjectForGood({ _id: f.id })).rejects.toThrow(
    "interrupted before chunk deletion",
  );
  expect(await files.countDocuments({ _id: new Types.ObjectId(file.id) })).toBe(0);
  expect(await chunks.countDocuments({ files_id: new Types.ObjectId(file.id) })).toBe(1);
  expect((await Job.findById("project-delete:" + f.id).lean())?.lastResult.fileIds).toContain(
    file.id,
  );
  await maintain();
  expect(await chunks.countDocuments({ files_id: new Types.ObjectId(file.id) })).toBe(0);
  expect(await Job.exists({ _id: "project-delete:" + f.id })).toBeNull();
  f.doc.destroy();
  f.doc.doc.destroy();
});

it("pages beyond preserved trash without changing malformed bytes", async () => {
  const f = await fixture(false);
  const { codec, bytes } = await packState(new Uint8Array([255]));
  await canvasFixture(() =>
    CanvasDoc.create({ _id: f.id, codec, state: bytes, rawBytes: 1, rev: 1 }),
  );
  const later = await createProject(f.user, { name: "Later", canvasWidth: 800, canvasHeight: 600 });
  for (const id of [f.id.toString(), later.id]) await deleteProject(f.user, id);
  await Project.updateMany(
    { ownerId: f.ownerId },
    { $set: { deletedAt: old() } },
    { timestamps: false },
  );
  const before = (await CanvasDoc.findById(f.id))!.state;
  const result = await maintain(1);
  expect(result.errors).toBe(1);
  expect(result.trashDeleted).toBe(1);
  expect(await Project.exists({ _id: later.id })).toBeNull();
  expect((await CanvasDoc.findById(f.id))!.state).toEqual(before);
  expect(await Project.exists({ _id: f.id })).not.toBeNull();
  f.doc.destroy();
  f.doc.doc.destroy();
});

it("account deletion never extends an already expired hosted room", async () => {
  const f = await fixture(false);
  const expiresAt = new Date(Date.now() - 1000);
  const room = await Room.create({
    code: "ABCDEF",
    name: "Expired",
    hostId: f.ownerId,
    mode: "shared",
    settings: { canvasWidth: 800, canvasHeight: 600 },
    expiresAt,
  });
  await deleteAccount(f.user);
  expect((await Room.findById(room._id).lean())?.expiresAt).toEqual(expiresAt);
  f.doc.destroy();
  f.doc.doc.destroy();
});

it.each(["project", "room"])(
  "late account-owned %s aborts final removal with login intact for retry",
  async (kind) => {
    const f = await fixture(false);
    await Account.create({
      userId: f.ownerId,
      provider: "google",
      providerAccountId: "lifecycle",
      type: "oauth",
    });
    await Session.create({
      userId: f.ownerId,
      sessionToken: "lifecycle-test",
      expires: new Date(Date.now() + 100_000),
    });
    let late = false;
    // Inject after all owned canvases were removed, while anonymizing other artwork.
    const clear = canvas.clearCanvasAuthor;
    vi.spyOn(canvas, "clearCanvasAuthor").mockImplementationOnce(async (id) => {
      await clear(id);
      if (kind === "project")
        await createProject(f.user, { name: "Late", canvasWidth: 800, canvasHeight: 600 });
      else
        await createRoom(
          {
            id: f.user,
            name: "Lifecycle",
            email: "lifecycle@example.com",
            image: null,
            username: null,
          },
          { mode: "shared" },
        );
      late = true;
    });
    await expect(deleteAccount(f.user)).rejects.toMatchObject({ status: 503, code: "BUSY" });
    expect(late).toBe(true);
    expect(await User.exists({ _id: f.user })).not.toBeNull();
    expect(await Account.countDocuments({ userId: f.ownerId })).toBe(1);
    expect(await Session.countDocuments({ userId: f.ownerId })).toBe(1);
    await deleteAccount(f.user);
    expect(await Project.countDocuments({ ownerId: f.ownerId })).toBe(0);
    expect(await User.exists({ _id: f.user })).toBeNull();
    f.doc.destroy();
    f.doc.doc.destroy();
  },
);

it("permanent cleanup clears live room canvas pointers without deleting the room or other users", async () => {
  const f = await fixture();
  const room = await Room.create({
    _id: f.roomId,
    code: "GHIJKL",
    name: "Keep room",
    hostId: f.ownerId,
    mode: "shared",
    settings: { canvasWidth: 800, canvasHeight: 600 },
    expiresAt: new Date(Date.now() + 86400_000),
    participants: [{ userId: f.ownerId, name: "Lifecycle", color: "#ffffff", canvasId: f.id }],
  });
  const rev = room.rev;
  await deleteProjectForGood({ _id: f.id });
  const after = await Room.findById(f.roomId).lean();
  expect(after?.participants[0].canvasId).toBeNull();
  expect(after?.rev).toBe(rev + 1);
  expect(await User.exists({ _id: f.user })).not.toBeNull();
  f.doc.destroy();
  f.doc.doc.destroy();
});

it.each(["prepare", "false", "after-write"])(
  "copy %s failure leaves no blank project, quota or partial artwork",
  async (failure) => {
    const f = await fixture();
    await f.append(f.draw());
    const source = await CanvasUpdate.find({ projectId: f.id }).sort({ _id: 1 }).lean();
    await expect(
      duplicateProject(f.user, f.id.toString(), undefined, {
        prepare: async (src) => {
          if (failure === "prepare") throw new Error("prepare interrupted");
          return canvas.prepareCanvasCopy(src);
        },
        write: async (copy, to, session) => {
          expect(session?.inTransaction()).toBe(true);
          if (failure === "false") return false;
          await canvas.writeCanvasCopy(copy, to, session);
          throw new Error("interrupted after artwork write");
        },
      }),
    ).rejects.toThrow();
    expect(await Project.countDocuments({ ownerId: f.ownerId })).toBe(1);
    expect((await User.findById(f.user).lean())?.projectCount).toBe(1);
    expect(await CanvasDoc.countDocuments()).toBe(0);
    expect(await ProjectOpen.countDocuments({ userId: f.ownerId })).toBe(1);
    expect(await CanvasUpdate.find({ projectId: f.id }).sort({ _id: 1 }).lean()).toEqual(source);
    const copy = await duplicateProject(f.user, f.id.toString(), undefined, {
      prepare: canvas.prepareCanvasCopy,
      write: canvas.writeCanvasCopy,
    });
    expect(await CanvasDoc.exists({ _id: copy.id })).not.toBeNull();
    expect(copy.drawingStartedAt).not.toBeNull();
    expect((await User.findById(f.user).lean())?.projectCount).toBe(2);
    f.doc.destroy();
    f.doc.doc.destroy();
  },
);
