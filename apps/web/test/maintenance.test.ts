import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { trusted, Types } from "mongoose";
import * as Y from "yjs";
import type { CurrentUser } from "@/lib/auth/session";
import { CanvasDoc } from "@/models/CanvasDoc";
import { CanvasUpdate } from "@/models/CanvasUpdate";
import { Job } from "@/models/Job";
import { Project } from "@/models/Project";
import { Reminder } from "@/models/Reminder";
import { Room } from "@/models/Room";
import { User } from "@/models/User";
import { canvasFixture, makeUser, startReplSet } from "./helpers/replset";

/**
 * The daily clean-up (lib/maintenance) through the real routes and services against an
 * isolated replica set: empty room canvases, cold storage, solo repacks, the trash, the
 * lease and deadline, reminder emails (a fake provider) and the unsubscribe link.
 */
const currentUser = vi.hoisted(() => ({ value: null as CurrentUser | null }));
vi.mock("@/lib/auth/session", () => ({
  getCurrentUser: async () => currentUser.value,
  requireUser: async () => currentUser.value,
}));
vi.mock("next/server", async (orig) => ({
  ...(await orig<typeof import("next/server")>()),
  connection: async () => {},
}));

const rooms = await import("@/app/api/rooms/route");
const join = await import("@/app/api/rooms/join/route");
const item = await import("@/app/api/rooms/[id]/route");
const sync = await import("@/app/api/projects/[id]/sync/route");
const updates = await import("@/app/api/projects/[id]/updates/route");
const projectsRoute = await import("@/app/api/projects/route");
const projectItem = await import("@/app/api/projects/[id]/route");
const cron = await import("@/app/api/cron/maintenance/route");
const unsubscribe = await import("@/app/api/email/unsubscribe/route");
const remindersSetting = await import("@/app/api/me/email-reminders/route");
const engine = await import("@drawtogether/engine");
const { runMaintenance } = await import("@/lib/maintenance/run");
/** The rules as they apply to data made after they started (see "data from before"). */
const run = (opts: Parameters<typeof runMaintenance>[0] = {}) =>
  runMaintenance({ dataEpoch: new Date(0), ...opts });
const { setEmailTransport } = await import("@/lib/email/send");
const { unsubscribeToken } = await import("@/lib/email/unsubscribe");
const { initialCanvasUpdate } = await import("@/lib/sync/init-doc");

const ORIGIN = "http://localhost:3000";
const DAY = 24 * 60 * 60 * 1000;
const ctx = (id = "") => ({ params: Promise.resolve({ id }) });
const noParams = { params: Promise.resolve({}) } as never;
const later = (days: number) => new Date(Date.now() + days * DAY);

function req(path: string, init: RequestInit & { json?: unknown; bytes?: Uint8Array } = {}) {
  const headers = new Headers(init.headers);
  headers.set("host", "localhost:3000");
  if (init.method && init.method !== "GET") headers.set("origin", ORIGIN);
  let body = init.body;
  if (init.json !== undefined) {
    headers.set("content-type", "application/json");
    body = JSON.stringify(init.json);
  }
  if (init.bytes !== undefined) {
    headers.set("content-type", "application/octet-stream");
    body = init.bytes as BodyInit;
  }
  return new Request(ORIGIN + path, { ...init, headers, body });
}

type U = CurrentUser;
async function user(name: string): Promise<U> {
  const id = await makeUser(name, 0);
  const { email } = (await User.findById(id).lean())!;
  return { id, name, email, image: null, username: null };
}
const as = (u: U) => {
  currentUser.value = u;
};
type RoomJson = { id: string; code: string; participants: { canvasId: string | null }[] };

async function sharedRoom(host: U, guest: U) {
  as(host);
  const res = await rooms.POST(
    req("/api/rooms", { method: "POST", json: { mode: "side-by-side" } }),
    noParams,
  );
  expect(res.status).toBe(201);
  const room = ((await res.json()) as { room: RoomJson }).room;
  as(guest);
  expect(
    (
      await join.POST(
        req("/api/rooms/join", { method: "POST", json: { code: room.code } }),
        noParams,
      )
    ).status,
  ).toBe(200);
  as(host);
  const started = await item.PATCH(
    req(`/api/rooms/${room.id}`, { method: "PATCH", json: { action: "start" } }),
    ctx(room.id),
  );
  expect(started.status).toBe(200);
  return ((await started.json()) as { room: RoomJson }).room;
}

async function open(u: U, projectId: string) {
  as(u);
  const res = await sync.POST(
    req(`/api/projects/${projectId}/sync`, { method: "POST", bytes: new Uint8Array() }),
    ctx(projectId),
  );
  expect(res.status).toBe(200);
  const bytes = new Uint8Array(await res.arrayBuffer());
  const store = engine.createDocStore();
  store.applyRemoteUpdate(bytes);
  return { store, bytes };
}

/** Changes `store` locally and returns the update it made. */
function change(store: ReturnType<typeof engine.createDocStore>, fn: () => void) {
  const sent: Uint8Array[] = [];
  const off = store.onUpdate((u, remote) => {
    if (!remote) sent.push(u);
  });
  fn();
  off();
  return Y.mergeUpdates(sent);
}
function draw(store: ReturnType<typeof engine.createDocStore>, author: string, x = 0) {
  const op = engine.lassoFillOp([x, 0, x + 100, 0, x + 100, 100, x, 100], 0xff0000, author)!;
  const layer = store.layers()[0].id;
  return { op, update: change(store, () => store.transact("local", (tx) => tx.addOp(layer, op))) };
}
async function push(u: U, projectId: string, bytes: Uint8Array) {
  as(u);
  return updates.POST(
    req(`/api/projects/${projectId}/updates`, { method: "POST", bytes }),
    ctx(projectId),
  );
}

/** A stored row's size in bytes (a BSON Binary from .lean()). */
const size = (b: unknown) => {
  const x = b as { length: number | (() => number) };
  return typeof x.length === "function" ? x.length() : x.length;
};

/** The canvas's content, as plain data (what people see), from a Yjs update. */
function content(update: Uint8Array) {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, update);
  const out = {
    meta: doc.getMap("meta").toJSON(),
    layerOrder: doc.getArray("layerOrder").toJSON(),
    layers: doc.getMap("layers").toJSON(),
    brushes: doc.getMap("brushes").toJSON(),
    blobs: doc.getMap("blobs").toJSON(),
  };
  doc.destroy();
  return out;
}

let db: Awaited<ReturnType<typeof startReplSet>>;
beforeAll(async () => {
  db = await startReplSet("drawtogether_maintenance_test");
}, 120_000);
afterAll(async () => {
  await db?.stop();
});
beforeEach(async () => {
  await db.reset();
  setEmailTransport(null);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  setEmailTransport(null);
});

describe("room canvases once their room has closed", () => {
  it("deletes a canvas nobody drew on (its owner gets the slot back), keeps a drawn one", async () => {
    const [ada, bo] = [await user("Ada"), await user("Bo")];
    const room = await sharedRoom(ada, bo);
    const [adaCanvas, boCanvas] = room.participants.map((p) => p.canvasId!);
    const { store } = await open(ada, adaCanvas);
    expect((await push(ada, adaCanvas, draw(store, ada.id).update)).status).toBe(201);
    expect((await User.findById(bo.id).lean())!.projectCount).toBe(1);

    // While the room is there, nothing changes.
    let r = await run({ now: later(2) });
    expect(r).toMatchObject({ ran: true, done: true, emptyCanvasesDeleted: 0, canvasesClosed: 0 });

    await Room.deleteOne({ _id: room.id }); // closed (the TTL index removes it)
    r = await run({ now: later(2) });
    expect(r).toMatchObject({ emptyCanvasesDeleted: 1, canvasesClosed: 1, errors: 0 });
    expect(await Project.exists({ _id: boCanvas })).toBeNull();
    expect(await CanvasUpdate.exists({ projectId: boCanvas })).toBeNull();
    expect((await User.findById(bo.id).lean())!.projectCount).toBe(0);
    const kept = (await Project.findById(adaCanvas).lean())!;
    expect(kept.roomClosedAt).toBeInstanceOf(Date);
    expect((await User.findById(ada.id).lean())!.projectCount).toBe(1);

    // Again: nothing more to do.
    r = await run({ now: later(2) });
    expect(r).toMatchObject({ emptyCanvasesDeleted: 0, canvasesClosed: 0 });
  });

  it("leaves an empty canvas touched within the last day", async () => {
    const [ada, bo] = [await user("Ada"), await user("Bo")];
    const room = await sharedRoom(ada, bo);
    await Room.deleteOne({ _id: room.id });
    const r = await run({ now: new Date(Date.now() + 60_000) });
    expect(r.emptyCanvasesDeleted).toBe(0);
    expect(await Project.countDocuments({ roomId: room.id })).toBe(2);
  });
});

describe("cold storage for quiet room canvases", () => {
  it("does not delete malformed room state as empty or rewrite it", async () => {
    const [ada, bo] = [await user("Ada"), await user("Bo")];
    const room = await sharedRoom(ada, bo);
    const canvas = room.participants[0].canvasId!;
    const opened = await open(ada, canvas);
    opened.store.doc.getMap("layers").set(opened.store.layerIds()[0], 1);
    const original = Buffer.from(opened.store.encodeDiff());
    await canvasFixture(async () => {
      await CanvasUpdate.deleteMany({ projectId: canvas });
      await CanvasUpdate.create({
        projectId: canvas,
        roomId: room.id,
        update: original,
        opIds: [],
      });
    });
    await Room.deleteOne({ _id: room.id });
    const result = await run({ now: later(40) });
    expect(result.errors).toBeGreaterThan(0);
    expect(await Project.findById(canvas)).not.toBeNull();
    const rows = await CanvasUpdate.find({ projectId: canvas });
    expect(rows).toHaveLength(1);
    expect(Buffer.from(rows[0].update)).toEqual(original);
  });

  it.each(["unknown-kind", "unknown-version", "pending"] as const)(
    "retains %s room history byte-for-byte instead of treating it as empty",
    async (kind) => {
      const [ada, bo] = [await user("Ada"), await user("Bo")];
      const room = await sharedRoom(ada, bo);
      const canvas = room.participants[0].canvasId!;
      const { store, bytes: base } = await open(ada, canvas);
      const layer = store.doc.getMap<Y.Map<unknown>>("layers").get(store.layerIds()[0])!;
      const sv = store.encodeStateVector();
      let update: Uint8Array;
      if (kind === "pending") {
        store.doc.getArray("layerOrder").push([store.layerIds()[0]]);
        const dependencySV = store.encodeStateVector();
        store.doc.getArray("layerOrder").push([store.layerIds()[0]]);
        update = store.encodeDiff(dependencySV);
      } else {
        (layer.get("ops") as Y.Array<unknown>).push([
          {
            id: "AAAAAAAAAAAAAAAA",
            k: kind === "unknown-kind" ? "future" : "stroke",
            v: 2,
          },
        ]);
        update = store.encodeDiff(sv);
      }
      const original = [Buffer.from(base), Buffer.from(update)];
      await canvasFixture(async () => {
        await CanvasUpdate.deleteMany({ projectId: canvas });
        for (const bytes of original)
          await CanvasUpdate.create({
            projectId: canvas,
            roomId: room.id,
            update: bytes,
            opIds: [],
          });
      });
      const { roomCanvasCleanupStatus } = await import("@/lib/sync/canvas-store");
      expect(await roomCanvasCleanupStatus(new Types.ObjectId(canvas))).toBe("preserve");
      await Room.deleteOne({ _id: room.id });
      await run({ now: later(40) });
      expect(await Project.findById(canvas)).not.toBeNull();
      const rows = await CanvasUpdate.find({ projectId: canvas }).sort({ _id: 1 });
      expect(rows.map((row) => Buffer.from(row.update))).toEqual(original);
      // Existing closed/trash metadata must not route the same bytes through another phase.
      await Project.updateOne(
        { _id: canvas },
        { $set: { roomClosedAt: new Date(0) } },
        { timestamps: false },
      );
      await run({ now: later(40) });
      await Project.updateOne(
        { _id: canvas },
        { $set: { deletedAt: new Date(0) } },
        { timestamps: false },
      );
      await run({ now: later(40) });
      expect(await Project.findById(canvas)).not.toBeNull();
      const retained = await CanvasUpdate.find({ projectId: canvas }).sort({ _id: 1 });
      expect(retained.map((row) => Buffer.from(row.update))).toEqual(original);
    },
  );

  it.each(["deleted-array", "overwritten-ops", "overwritten-layer", "removed-layer"] as const)(
    "preserves original rows and solo bytes containing %s history across every automatic path",
    async (kind) => {
      const [ada, bo] = [await user("Ada"), await user("Bo")];
      const room = await sharedRoom(ada, bo);
      const canvas = room.participants[0].canvasId!;
      const { bytes: initial } = await open(ada, canvas);
      const s = engine.createDocStore(new Y.Doc({ gc: false }));
      s.applyRemoteUpdate(initial);
      const parts: Uint8Array[] = [initial];
      const off = s.onUpdate((update) => parts.push(update));
      const layers = s.doc.getMap<Y.Map<unknown>>("layers");
      const id = s.layerIds()[0];
      const layer = layers.get(id)!;
      const ops = layer.get("ops") as Y.Array<unknown>;
      ops.push([{ id: "AAAAAAAAAAAAAAAA", k: "future", v: 2, data: "retain history" }]);
      if (kind === "deleted-array") ops.delete(0);
      else if (kind === "overwritten-ops") layer.set("ops", new Y.Array());
      else if (kind === "overwritten-layer") {
        const replacement = new Y.Map<unknown>();
        for (const [key, value] of layer) if (key !== "ops") replacement.set(key, value);
        replacement.set("ops", new Y.Array());
        layers.set(id, replacement);
      } else {
        layers.delete(id);
        s.doc.getArray("layerOrder").delete(0, s.doc.getArray("layerOrder").length);
      }
      off();
      const state = Y.mergeUpdates(parts);
      expect(engine.inspectDocumentState(state)).toMatchObject({
        status: "valid",
        unknownOperations: 0,
        historyUnassessable: true,
        emptyCleanup: "preserve",
      });
      const store = await import("@/lib/sync/canvas-store");
      const originals = [
        ...parts,
        ...Array.from({ length: store.COMPACT_AT + 1 - parts.length }, () => Y.mergeUpdates([])),
      ].map((bytes) => Buffer.from(bytes));
      await canvasFixture(async () => {
        await CanvasUpdate.deleteMany({ projectId: canvas });
        for (const bytes of originals)
          await CanvasUpdate.create({
            projectId: canvas,
            roomId: room.id,
            update: bytes,
            opIds: [],
          });
      });
      const originalRows = await CanvasUpdate.find({ projectId: canvas }).sort({ _id: 1 });
      const assertRowsUnchanged = async () => {
        const rows = await CanvasUpdate.find({ projectId: canvas }).sort({ _id: 1 });
        expect(rows.map((row) => String(row._id))).toEqual(
          originalRows.map((row) => String(row._id)),
        );
        expect(rows.map((row) => Buffer.from(row.update))).toEqual(originals);
      };
      const projectId = new Types.ObjectId(canvas);
      expect(await store.roomCanvasCleanupStatus(projectId)).toBe("preserve");
      await store.canvasState({ _id: projectId, roomId: room.id }); // exceeds compaction threshold
      await assertRowsUnchanged();
      expect(await store.archiveRoomCanvas(projectId)).toBeNull();
      await assertRowsUnchanged();
      expect(store.withoutDeletedContent(state)).toBe(state);
      const emptyCanvas = room.participants[1].canvasId!;
      expect(await store.roomCanvasCleanupStatus(new Types.ObjectId(emptyCanvas))).toBe("empty");
      await Room.deleteOne({ _id: room.id });
      await run({ now: later(2) }); // Would delete a genuinely empty room canvas.
      expect(await Project.findById(canvas)).not.toBeNull();
      expect(await Project.findById(emptyCanvas)).toBeNull();
      expect(await CanvasUpdate.exists({ projectId: emptyCanvas })).toBeNull();
      await assertRowsUnchanged();
      await Project.updateOne(
        { _id: canvas },
        {
          $set: {
            roomClosedAt: new Date(0),
            deletedAt: new Date(0),
          },
        },
        { timestamps: false },
      );

      const solo = await Project.create({
        ownerId: ada.id,
        name: "Retained history",
        canvasWidth: 800,
        canvasHeight: 600,
        deletedAt: new Date(0),
      });
      const { packState } = await import("@/lib/sync/codec");
      const { codec, bytes } = await packState(state);
      await canvasFixture(() =>
        CanvasDoc.create({
          _id: solo._id,
          codec,
          state: bytes,
          rawBytes: state.byteLength,
          rev: 1,
          updatedAt: new Date(0),
          packedAt: null,
        }),
      );
      expect(await store.repackSoloCanvas(solo._id)).toBeNull();
      await run({ now: later(40) }); // Archive, solo repack and trash admission all run.
      expect(await Project.findById(canvas)).not.toBeNull();
      expect(await Project.findById(solo._id)).not.toBeNull();
      await assertRowsUnchanged();
      const saved = (await CanvasDoc.findById(solo._id))!;
      expect(saved.rev).toBe(1);
      expect(saved.packedAt).toBeNull();
      expect(Buffer.from(saved.state)).toEqual(bytes);
    },
  );

  it("packs deletion-free history into one smaller row that opens to the same drawing", async () => {
    const [ada, bo] = [await user("Ada"), await user("Bo")];
    const room = await sharedRoom(ada, bo);
    const canvas = room.participants[0].canvasId!;
    const { store } = await open(ada, canvas);
    const ops: string[] = [];
    for (let i = 0; i < 12; i++) {
      const d = draw(store, ada.id, i * 10);
      ops.push(d.op.id);
      expect((await push(ada, canvas, d.update)).status).toBe(201);
    }
    // Deleted/overwritten content is deliberately retained by the conservative policy;
    // this positive archive case has no such historical content to classify.
    const before = await open(bo, canvas);
    const oldSv = Y.encodeStateVectorFromUpdate(before.bytes);
    const rowsBefore = await CanvasUpdate.find({ projectId: canvas }).lean();
    const bytesBefore = rowsBefore.reduce((n, r) => n + size(r.update), 0);
    await Room.deleteOne({ _id: room.id });

    await run({ now: later(2) }); // closes it
    let r = await run({ now: later(40) }); // a month later: packs it
    expect(r).toMatchObject({ roomCanvasesPacked: 1, errors: 0 });
    expect(r.bytesSaved).toBeGreaterThan(0);
    const rows = await CanvasUpdate.find({ projectId: canvas }).lean();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ compacted: true, codec: expect.stringMatching(/^(zstd|br)$/) });
    expect(size(rows[0].update)).toBeLessThan(bytesBefore);
    expect(new Set(rows[0].opIds)).toEqual(new Set(ops));
    expect((await Project.findById(canvas).lean())!.archivedAt).toBeInstanceOf(Date);

    // Opens to the same drawing, whole or as a diff from an older copy.
    const after = await open(bo, canvas);
    expect(content(after.bytes)).toEqual(content(before.bytes));
    as(bo);
    const diff = await sync.POST(
      req(`/api/projects/${canvas}/sync`, { method: "POST", bytes: oldSv }),
      ctx(canvas),
    );
    expect(diff.status).toBe(200);
    const merged = Y.mergeUpdates([before.bytes, new Uint8Array(await diff.arrayBuffer())]);
    expect(content(merged)).toEqual(content(before.bytes));

    // Packed once: the next run leaves it alone.
    r = await run({ now: later(41) });
    expect(r.roomCanvasesPacked).toBe(0);

    // The owner draws on it again (and may bring back an erased stroke): it works, and it
    // can be packed again once quiet.
    const again = draw(after.store, ada.id, 500);
    expect((await push(ada, canvas, again.update)).status).toBe(201);
    expect((await Project.findById(canvas).lean())!.archivedAt).toBeNull();
    const reopened = await open(bo, canvas);
    expect(JSON.stringify(content(reopened.bytes))).toContain(again.op.id);
  });

  it("keeps a stroke that arrives while it is being packed", async () => {
    const { archiveRoomCanvas } = await import("@/lib/sync/service");
    const [ada, bo] = [await user("Ada"), await user("Bo")];
    const room = await sharedRoom(ada, bo);
    const canvas = room.participants[0].canvasId!;
    const { store } = await open(ada, canvas);
    expect((await push(ada, canvas, draw(store, ada.id).update)).status).toBe(201);
    // A save starts while the archive holds the owner gate. It must commit afterward,
    // rather than being deleted with the rows consumed by the archive transaction.
    const late = draw(store, ada.id, 300);
    const create = CanvasUpdate.create.bind(CanvasUpdate);
    let pending: Promise<Response> | undefined;
    const spy = vi.spyOn(CanvasUpdate, "create").mockImplementationOnce((async (
      doc: never,
      options: never,
    ) => {
      pending = push(ada, canvas, late.update);
      return create(doc, options);
    }) as never);
    const { Types } = await import("mongoose");
    expect(await archiveRoomCanvas(new Types.ObjectId(canvas))).not.toBeNull();
    spy.mockRestore();
    expect(pending).toBeDefined();
    expect((await pending!).status).toBe(201);
    const after = await open(bo, canvas);
    expect(JSON.stringify(content(after.bytes))).toContain(late.op.id);
  });
});

describe("solo canvases and the trash", () => {
  it("preserves malformed solo artwork instead of repacking or automatically purging it", async () => {
    const ada = await user("Ada");
    const project = await Project.create({
      ownerId: ada.id,
      name: "Recovery",
      canvasWidth: 100,
      canvasHeight: 100,
      deletedAt: new Date(Date.now() - 40 * DAY),
    });
    const s = engine.createDocStore();
    s.applyRemoteUpdate(
      initialCanvasUpdate({ width: 100, height: 100, backgroundColor: "#ffffff", ownerId: ada.id }),
    );
    s.doc.getMap("layers").set(s.layerIds()[0], 1);
    const state = s.encodeDiff();
    const { packState } = await import("@/lib/sync/codec");
    const { codec, bytes } = await packState(state);
    await canvasFixture(() =>
      CanvasDoc.create({
        _id: project._id,
        codec,
        state: bytes,
        rawBytes: state.byteLength,
        rev: 1,
      }),
    );
    const result = await run({ now: later(40) });
    expect(result.errors).toBeGreaterThan(0);
    expect(await Project.findById(project._id)).not.toBeNull();
    const saved = await CanvasDoc.findById(project._id);
    expect(saved!.rev).toBe(1);
    expect(Buffer.from(saved!.state)).toEqual(bytes);
  });

  async function soloCanvas(u: U) {
    as(u);
    const res = await projectsRoute.POST(
      req("/api/projects", {
        method: "POST",
        json: { name: "Mine", canvasWidth: 800, canvasHeight: 600 },
      }),
      noParams,
    );
    expect(res.status).toBe(201);
    return ((await res.json()) as { project: { id: string } }).project.id;
  }

  it("retains a quiet solo canvas with deletion history without repacking it", async () => {
    const ada = await user("Ada");
    const id = await soloCanvas(ada);
    // A new solo canvas starts empty; the browser gives it its first state.
    const first = initialCanvasUpdate({
      width: 800,
      height: 600,
      backgroundColor: "#ffffff",
      ownerId: ada.id,
    });
    const store = engine.createDocStore();
    store.applyRemoteUpdate(first);
    const ops: string[] = [];
    let all = Y.mergeUpdates([first, draw(store, ada.id).update]);
    for (let i = 1; i < 10; i++) {
      const d = draw(store, ada.id, i * 10);
      ops.push(d.op.id);
      all = Y.mergeUpdates([all, d.update]);
    }
    for (const op of ops.slice(0, 5)) {
      const layer = store.layers()[0].id;
      all = Y.mergeUpdates([
        all,
        change(store, () => store.transact("local", (tx) => tx.removeOp(layer, op))),
      ]);
    }
    expect((await push(ada, id, all)).status).toBe(201);
    const before = await open(ada, id);
    const original = (await CanvasDoc.findById(id).lean())!;

    const r = await run({ now: later(40) });
    expect(r).toMatchObject({ soloCanvasesPacked: 0, errors: 0 });
    const doc = (await CanvasDoc.findById(id).lean())!;
    expect(doc.rawBytes).toBe(original.rawBytes);
    expect(doc.rev).toBe(original.rev);
    expect(Buffer.from(doc.state)).toEqual(Buffer.from(original.state));
    expect(doc.packedAt).toBeNull();
    expect(content((await open(ada, id)).bytes)).toEqual(content(before.bytes));
    expect((await run({ now: later(41) })).soloCanvasesPacked).toBe(0);

    // A save afterwards works and makes it eligible again later.
    expect((await push(ada, id, draw(before.store, ada.id, 900).update)).status).toBe(201);
    expect((await CanvasDoc.findById(id).lean())!.packedAt).toBeNull();
  });

  it("deletes canvases in the trash for 30 days, not newer ones", async () => {
    const ada = await user("Ada");
    const [old, recent] = [await soloCanvas(ada), await soloCanvas(ada)];
    as(ada);
    for (const id of [old, recent]) {
      expect(
        (await projectItem.DELETE(req(`/api/projects/${id}`, { method: "DELETE" }), ctx(id)))
          .status,
      ).toBe(204);
    }
    await Project.updateOne({ _id: old }, { $set: { deletedAt: new Date(Date.now() - 31 * DAY) } });
    const r = await run();
    expect(r).toMatchObject({ trashDeleted: 1, errors: 0 });
    expect(await Project.exists({ _id: old })).toBeNull();
    expect(await Project.exists({ _id: recent })).not.toBeNull();
    // The slot was given back when it went to the trash, not a second time.
    expect((await User.findById(ada.id).lean())!.projectCount).toBe(0);
  });
});

describe("running the job", () => {
  it("one run at a time; a run out of time stops and the next carries on", async () => {
    await Job.create({ _id: "maintenance", leaseUntil: new Date(Date.now() + 60_000) });
    expect((await run()).ran).toBe(false);
    await Job.updateOne({ _id: "maintenance" }, { $set: { leaseUntil: new Date(0) } });

    const ada = await user("Ada");
    as(ada);
    const res = await projectsRoute.POST(
      req("/api/projects", {
        method: "POST",
        json: { name: "Old", canvasWidth: 800, canvasHeight: 600 },
      }),
      noParams,
    );
    const id = ((await res.json()) as { project: { id: string } }).project.id;
    await projectItem.DELETE(req(`/api/projects/${id}`, { method: "DELETE" }), ctx(id));
    await Project.updateOne({ _id: id }, { $set: { deletedAt: new Date(Date.now() - 31 * DAY) } });

    const out = await run({ budgetMs: 0 });
    expect(out).toMatchObject({ ran: true, done: false, trashDeleted: 0 });
    const next = await run();
    expect(next).toMatchObject({ ran: true, done: true, trashDeleted: 1 });
    expect((await Job.findById("maintenance").lean())!.lastResult).toMatchObject({
      trashDeleted: 1,
    });
  });

  it("the route only runs for the scheduler's secret", async () => {
    vi.stubEnv("CRON_SECRET", "");
    expect((await cron.GET(req("/api/cron/maintenance"))).status).toBe(503);
    vi.stubEnv("CRON_SECRET", "test-cron-secret");
    expect((await cron.GET(req("/api/cron/maintenance"))).status).toBe(401);
    expect(
      (await cron.GET(req("/api/cron/maintenance", { headers: { authorization: "Bearer nope" } })))
        .status,
    ).toBe(401);
    const ok = await cron.GET(
      req("/api/cron/maintenance", { headers: { authorization: "Bearer test-cron-secret" } }),
    );
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ ran: true, done: true });
  });
});

describe("reminder emails", () => {
  const outbox: { to: string; subject: string; text: string; headers?: Record<string, string> }[] =
    [];
  const fake = () => {
    outbox.length = 0;
    setEmailTransport({ send: async (e) => void outbox.push(e) });
  };

  async function waitingRoom(host: U, guest: U) {
    as(host);
    const res = await rooms.POST(
      req("/api/rooms", { method: "POST", json: { mode: "shared" } }),
      noParams,
    );
    const room = ((await res.json()) as { room: RoomJson }).room;
    as(guest);
    await join.POST(
      req("/api/rooms/join", { method: "POST", json: { code: room.code } }),
      noParams,
    );
    return room;
  }

  it("sends nothing while email isn't set up", async () => {
    const [ada, bo] = [await user("Ada"), await user("Bo")];
    await waitingRoom(ada, bo);
    const r = await run({ now: new Date(Date.now() + 3 * 3_600_000) });
    expect(r.emailsSent).toBe(0);
    expect(await Reminder.countDocuments()).toBe(0);
  });

  it("tells a host their friends are waiting, once, and never someone who turned it off", async () => {
    fake();
    const [ada, bo, cy, di] = [
      await user("Ada"),
      await user("Bo"),
      await user("Cy"),
      await user("Di"),
    ];
    const room = await waitingRoom(ada, bo);
    await waitingRoom(cy, di);
    as(cy);
    expect(
      (
        await remindersSetting.PUT(
          req("/api/me/email-reminders", { method: "PUT", json: { on: false } }),
          noParams,
        )
      ).status,
    ).toBe(200);
    // Just made: not yet.
    expect((await run()).emailsSent).toBe(0);
    // Quiet for 3 hours: the host hears; Cy turned them off.
    const r = await run({ now: new Date(Date.now() + 3 * 3_600_000) });
    expect(r).toMatchObject({ emailsSent: 1, remindersSent: 1 });
    expect(outbox).toHaveLength(1);
    expect(outbox[0].to).toBe(ada.email);
    expect(outbox[0].subject).toContain("waiting");
    expect(outbox[0].text).toContain(`/room/${room.code}`);
    expect(outbox[0].headers?.["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    // Not again.
    expect((await run({ now: new Date(Date.now() + 4 * 3_600_000) })).emailsSent).toBe(0);
  });

  it("tells everyone in a started room that went quiet, in one email a day", async () => {
    fake();
    const [ada, bo] = [await user("Ada"), await user("Bo")];
    await sharedRoom(ada, bo);
    await sharedRoom(ada, bo);
    expect((await run({ now: later(10) })).emailsSent).toBe(0);
    const r = await run({ now: later(24) }); // quiet 24 days: closes in 6
    expect(r).toMatchObject({ emailsSent: 2, remindersSent: 4 });
    expect(outbox.map((e) => e.to).sort()).toEqual([ada.email, bo.email].sort());
    expect(outbox[0].subject).toBe("2 of your rooms need you");
  });

  it("a failed send is tried again next time", async () => {
    const [ada, bo] = [await user("Ada"), await user("Bo")];
    await waitingRoom(ada, bo);
    setEmailTransport({
      send: async () => {
        throw new Error("provider down");
      },
    });
    const at = new Date(Date.now() + 3 * 3_600_000);
    expect((await run({ now: at })).emailsSent).toBe(0);
    expect(await Reminder.countDocuments()).toBe(0);
    fake();
    expect((await run({ now: at })).emailsSent).toBe(1);
  });

  it("the unsubscribe link asks first, then turns them off; a forged one does nothing", async () => {
    vi.stubEnv("AUTH_SECRET", "test-auth-secret-for-unsubscribe-links");
    const ada = await user("Ada");
    const good = `/api/email/unsubscribe?u=${ada.id}&t=${unsubscribeToken(ada.id)}`;
    const shown = await unsubscribe.GET(req(good));
    expect(shown.status).toBe(200);
    expect(await shown.text()).toContain('<form method="post"');
    expect((await User.findById(ada.id).lean())!.emailReminders).not.toBe(false);
    // Anything else on the link stays out of the page's form.
    const extra = await (
      await unsubscribe.GET(req(`${good}&next=%22%3E%3Cscript%3Ex%3C%2Fscript%3E&u2=1`))
    ).text();
    expect(extra).toContain(
      `action="/api/email/unsubscribe?u=${ada.id}&amp;t=${unsubscribeToken(ada.id)}"`,
    );
    expect(extra).not.toContain("next=");
    expect(extra).not.toContain("<script>");

    const bo = await user("Bo");
    for (const bad of [
      `/api/email/unsubscribe?u=${bo.id}&t=${unsubscribeToken(ada.id)}`,
      `/api/email/unsubscribe?u=${ada.id}&t=AAAAAAAAAAAAAAAAAAAAAA`,
      `/api/email/unsubscribe?u=nope&t=x`,
    ]) {
      expect((await unsubscribe.POST(req(bad, { method: "POST" }))).status).toBe(400);
    }
    expect(await User.countDocuments({ emailReminders: false })).toBe(0);

    expect((await unsubscribe.POST(req(good, { method: "POST" }))).status).toBe(200);
    expect((await User.findById(ada.id).lean())!.emailReminders).toBe(false);
  });
});

describe("data from before the rules started counts as new that day", () => {
  const at = (epoch: Date, days: number) => new Date(epoch.getTime() + days * DAY);

  it("the trash: 30 days from that day, however long ago it was deleted", async () => {
    const epoch = new Date();
    const ada = await user("Ada");
    as(ada);
    const res = await projectsRoute.POST(
      req("/api/projects", {
        method: "POST",
        json: { name: "Old", canvasWidth: 800, canvasHeight: 600 },
      }),
      noParams,
    );
    const id = ((await res.json()) as { project: { id: string } }).project.id;
    await projectItem.DELETE(req(`/api/projects/${id}`, { method: "DELETE" }), ctx(id));
    await Project.updateOne({ _id: id }, { $set: { deletedAt: at(epoch, -90) } });
    expect((await runMaintenance({ dataEpoch: epoch, now: at(epoch, 29) })).trashDeleted).toBe(0);
    expect(await Project.exists({ _id: id })).not.toBeNull();
    expect((await runMaintenance({ dataEpoch: epoch, now: at(epoch, 31) })).trashDeleted).toBe(1);
  });

  it("room canvases: an empty one waits a day from then, a drawn one a month before packing", async () => {
    const epoch = new Date();
    const [ada, bo] = [await user("Ada"), await user("Bo")];
    const room = await sharedRoom(ada, bo);
    const [drawn, empty] = room.participants.map((p) => p.canvasId!);
    const { store } = await open(ada, drawn);
    expect((await push(ada, drawn, draw(store, ada.id).update)).status).toBe(201);
    // Both last touched long before the rules started; the room is gone.
    await Project.updateMany(
      { _id: trusted({ $in: [drawn, empty] }) },
      { $set: { updatedAt: at(epoch, -200) } },
      { timestamps: false },
    );
    await Room.deleteOne({ _id: room.id });

    let r = await runMaintenance({ dataEpoch: epoch, now: at(epoch, 0.5) });
    expect(r).toMatchObject({ emptyCanvasesDeleted: 0, canvasesClosed: 1, roomCanvasesPacked: 0 });
    expect(await Project.exists({ _id: empty })).not.toBeNull();
    r = await runMaintenance({ dataEpoch: epoch, now: at(epoch, 2) });
    expect(r).toMatchObject({ emptyCanvasesDeleted: 1, roomCanvasesPacked: 0 });
    r = await runMaintenance({ dataEpoch: epoch, now: at(epoch, 29) });
    expect(r.roomCanvasesPacked).toBe(0);
    r = await runMaintenance({ dataEpoch: epoch, now: at(epoch, 31) });
    expect(r.roomCanvasesPacked).toBe(1);
    expect(JSON.stringify(content((await open(ada, drawn)).bytes))).toContain(ada.id);
  });

  it("starts on 2026-12-16, Mongolia time", async () => {
    const { DATA_EPOCH } = await import("@/lib/maintenance/run");
    expect(DATA_EPOCH.toISOString()).toBe("2026-12-15T16:00:00.000Z");
  });
});
