import path from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import mongoose, { Types } from "mongoose";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import type { CurrentUser } from "@/lib/auth/session";
import { CanvasDoc } from "@/models/CanvasDoc";
import { CanvasUpdate } from "@/models/CanvasUpdate";
import { Project } from "@/models/Project";
import { User } from "@/models/User";
import { CanvasWriteOutsideStoreError, runCanvasWrite } from "@/lib/sync/canvas-write-guard";
import { canvasFixture, makeUser, startReplSet, takeCanvasWrites } from "./helpers/replset";
import { pngPatch } from "../load/capacity-fixtures";

/**
 * Stage C2: layer limits on stored canvases, and the canvas store as the only writer of
 * canvas state. Real services and routes against an isolated replica set.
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

const engine = await import("@drawtogether/engine");
const store = await import("@/lib/sync/canvas-store");
const { liveLayerCount, layersOf, layersBeforeAfter } = await import("@/lib/sync/layer-count");
const { initialCanvasUpdate } = await import("@/lib/sync/init-doc");
const { packState } = await import("@/lib/sync/codec");
const { LAYER_FLOOR } = await import("@/lib/billing/layers");
const { FREE_LIMITS, PRO_LIMITS } = await import("@/lib/billing/plans");
const updates = await import("@/app/api/projects/[id]/updates/route");
const checkpointRoute = await import("@/app/api/projects/[id]/checkpoint/route");
const duplicate = await import("@/app/api/projects/[id]/duplicate/route");

type Store = ReturnType<typeof engine.createDocStore>;
const LIMIT = FREE_LIMITS.layers;
const ORIGIN = "http://localhost:3000";
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

describe("manual room checkpoint generations (real MongoDB transactions)", () => {
  it("rolls back the new seed if generation publication fails, and can retry safely", async () => {
    const { client, args } = await fixture();
    const preview = await store.checkpointRoomCanvas({ ...args, epoch: 0 });
    const before = JSON.stringify(await CanvasUpdate.find({ projectId: args.projectId }).lean());
    const commit = {
      ...args,
      epoch: 0,
      revision: preview.revision,
      requestId: crypto.randomUUID(),
    };
    const fail = vi.spyOn(Project, "updateOne").mockImplementationOnce(() => {
      throw new Error("injected checkpoint publication failure");
    });
    try {
      await expect(store.checkpointRoomCanvas(commit)).rejects.toThrow(/publication failure/);
    } finally {
      fail.mockRestore();
    }
    expect(JSON.stringify(await CanvasUpdate.find({ projectId: args.projectId }).lean())).toBe(
      before,
    );
    expect((await Project.findById(args.projectId).lean())!.canvasEpoch).toBe(0);
    expect(await store.checkpointRoomCanvas(commit)).toMatchObject({ committed: true, epoch: 1 });
    client.destroy();
    client.doc.destroy();
  });

  it("requires owner permission and explicit confirmation; the rollout defaults closed", async () => {
    const { client, args, owner } = await fixture();
    const editor = await person("Checkpoint editor");
    await Project.updateOne(
      { _id: args.projectId },
      { $push: { collaborators: { userId: editor.id, role: "editor", addedBy: owner.id } } },
    );
    const call = (body: unknown) =>
      checkpointRoute.POST(
        req(`/api/projects/${args.projectId}/checkpoint`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
        ctx(String(args.projectId)),
      );
    const original = JSON.stringify(await CanvasUpdate.find({ projectId: args.projectId }).lean());
    currentUser.value = editor;
    expect((await call({ epoch: 0 })).status).toBe(403);
    currentUser.value = owner;
    expect((await call({ epoch: 0, requestId: crypto.randomUUID(), revision: 1 })).status).toBe(
      400,
    );
    vi.stubEnv("CANVAS_CHECKPOINT_ENABLED", "false");
    expect((await call({ epoch: 0 })).status).toBe(503);
    expect(JSON.stringify(await CanvasUpdate.find({ projectId: args.projectId }).lean())).toBe(
      original,
    );
    client.destroy();
    client.doc.destroy();
  });
  it("preserves an existing 65-layer generation and still refuses layer-count increases", async () => {
    vi.stubEnv("CANVAS_CHECKPOINT_ENABLED", "true");
    const owner = await person("Grandfather checkpoint"),
      roomId = new Types.ObjectId();
    const project = await Project.create({
      ownerId: owner.id,
      roomId,
      name: "Grandfather",
      canvasWidth: 400,
      canvasHeight: 300,
    });
    const original = overLimitState(63, owner.id);
    await canvasFixture(() =>
      CanvasUpdate.create({
        projectId: project._id,
        roomId,
        update: Buffer.from(original),
        compacted: true,
      }),
    );
    const args = { projectId: project._id, ownerId: new Types.ObjectId(owner.id), epoch: 0 };
    const preview = await store.checkpointRoomCanvas(args);
    expect(preview.layers).toBe(65);
    await store.checkpointRoomCanvas({
      ...args,
      revision: preview.revision,
      requestId: crypto.randomUUID(),
    });
    const s = device(await store.canvasState({ _id: project._id, roomId }));
    expect(s.layers()).toHaveLength(65);
    await store.appendRoomUpdate({
      ...args,
      roomId,
      userId: owner.id,
      epoch: 1,
      update: draw(s, owner.id),
      opIds: [],
    });
    const increase = change(s, () =>
      s.doc.transact(() => {
        const id = new Types.ObjectId().toString(),
          map = new Y.Map<unknown>();
        for (const [key, value] of s.doc.getMap<Y.Map<unknown>>("layers").get(s.layerIds()[0])!)
          if (key !== "ops") map.set(key, key === "id" ? id : value);
        map.set("ops", new Y.Array());
        s.doc.getMap("layers").set(id, map);
        s.doc.getArray("layerOrder").push([id]);
      }, "local"),
    );
    await expect(
      store.appendRoomUpdate({
        ...args,
        roomId,
        userId: owner.id,
        epoch: 1,
        update: increase,
        opIds: [],
      }),
    ).rejects.toMatchObject({ code: "LAYER_LIMIT" });
    expect(layersOf(await store.canvasState({ _id: project._id, roomId }))).toBe(65);
    s.destroy();
    s.doc.destroy();
  });
  async function fixture() {
    vi.stubEnv("CANVAS_CHECKPOINT_ENABLED", "true");
    const owner = await person("Checkpoint"),
      roomId = new Types.ObjectId();
    const project = await Project.create({
      ownerId: owner.id,
      roomId,
      name: "Checkpoint",
      canvasWidth: 400,
      canvasHeight: 300,
    });
    const client = blank(owner.id);
    for (let i = 0; i < 8; i++) {
      const id = new Types.ObjectId().toString();
      const image = await engine.prepareBlob(new Uint8Array(pngPatch(i + 1)), "patch");
      client.transact("local", (tx) => {
        const layer = tx.addLayer({ name: id, createdBy: owner.id });
        tx.putBlobRef(image.hash, image.ref);
        tx.addOp(layer, {
          v: 1,
          k: "raster",
          id: engine.newId(),
          by: owner.id,
          t: i,
          bbox: [0, 0, 48, 48],
          place: { patch: image.hash, at: [0, 0] },
        });
        for (let j = 0; j < 5; j++)
          tx.addOp(layer, engine.lassoFillOp([j, 0, j + 5, 0, j + 5, 5], 0x3366ff, owner.id)!);
        tx.deleteLayer(layer);
      });
    }
    const args = {
      projectId: project._id,
      roomId,
      ownerId: new Types.ObjectId(owner.id),
      userId: owner.id,
    };
    await store.appendRoomUpdate({ ...args, update: full(client), opIds: [] });
    return { client, args, owner };
  }

  it("preserves every original row ID/byte, fences legacy writes, and supports new-epoch undo/reconnect", async () => {
    const { client, args } = await fixture();
    const rows = await CanvasUpdate.find({ projectId: args.projectId }).lean();
    const original = JSON.stringify(rows);
    const preview = await store.checkpointRoomCanvas({ ...args, epoch: 0 });
    expect(preview.committed).toBe(false);
    expect(preview.bytesAfter!).toBeLessThan(preview.bytesBefore! / 2);
    const empty = blank(args.userId);
    const baseline = await packState(empty.encodeDiff());
    expect(preview.bytesAfter!).toBeLessThan(baseline.bytes.byteLength + 100);
    empty.destroy();
    empty.doc.destroy();
    expect(JSON.stringify(await CanvasUpdate.find({ projectId: args.projectId }).lean())).toBe(
      original,
    );
    const commit = {
      ...args,
      epoch: 0,
      revision: preview.revision,
      requestId: crypto.randomUUID(),
    };
    expect(await store.checkpointRoomCanvas(commit)).toMatchObject({ committed: true, epoch: 1 });
    expect(await store.checkpointRoomCanvas(commit)).toMatchObject({ committed: true, epoch: 1 });
    const recovery = await store.readRoomRecovery(args.projectId, 0);
    expect(recovery.map((row) => row.id)).toEqual(rows.map((row) => String(row._id)));
    expect(
      JSON.stringify(
        await CanvasUpdate.find({
          _id: mongoose.trusted({ $in: rows.map((row) => row._id) }),
        }).lean(),
      ),
    ).toBe(original);
    await expect(
      store.appendRoomUpdate({ ...args, update: draw(client, args.userId), opIds: [] }),
    ).rejects.toMatchObject({ code: "CANVAS_EPOCH_CHANGED" });
    const state = await store.canvasState({ _id: args.projectId, roomId: args.roomId });
    const next = device(state);
    expect(next.canUndo()).toBe(false);
    const update = draw(next, args.userId);
    await store.appendRoomUpdate({ ...args, epoch: 1, update, opIds: [] });
    const undo = change(next, () => next.undo());
    await store.appendRoomUpdate({ ...args, epoch: 1, update: undo, opIds: [] });
    const redo = change(next, () => next.redo());
    await store.appendRoomUpdate({ ...args, epoch: 1, update: redo, opIds: [] });
    const reconnect = device(await store.canvasState({ _id: args.projectId, roomId: args.roomId }));
    expect(reconnect.ops(reconnect.layerIds()[0])).toEqual(next.ops(next.layerIds()[0]));
    expect(await store.canvasCleanupStatus(args.projectId)).toBe("preserve");
    await store.archiveRoomCanvas(args.projectId);
    expect(
      JSON.stringify(
        await CanvasUpdate.find({
          _id: mongoose.trusted({ $in: rows.map((row) => row._id) }),
        }).lean(),
      ),
    ).toBe(original);
    for (const s of [client, next, reconnect]) {
      s.destroy();
      s.doc.destroy();
    }
  });

  it("rejects a stale preview after an append without partial checkpoint persistence", async () => {
    const { client, args } = await fixture();
    const preview = await store.checkpointRoomCanvas({ ...args, epoch: 0 });
    await store.appendRoomUpdate({ ...args, update: draw(client, args.userId), opIds: [] });
    const before = JSON.stringify(await CanvasUpdate.find({ projectId: args.projectId }).lean());
    await expect(
      store.checkpointRoomCanvas({
        ...args,
        epoch: 0,
        revision: preview.revision,
        requestId: crypto.randomUUID(),
      }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(JSON.stringify(await CanvasUpdate.find({ projectId: args.projectId }).lean())).toBe(
      before,
    );
    expect((await Project.findById(args.projectId).lean())!.canvasEpoch).toBe(0);
    client.destroy();
    client.doc.destroy();
  });

  it("serializes a concurrent append and checkpoint; an accepted append is never lost", async () => {
    const { client, args } = await fixture();
    const preview = await store.checkpointRoomCanvas({ ...args, epoch: 0 });
    const update = draw(client, args.userId);
    const [append, checkpoint] = await Promise.allSettled([
      store.appendRoomUpdate({ ...args, update, opIds: [] }),
      store.checkpointRoomCanvas({
        ...args,
        epoch: 0,
        revision: preview.revision,
        requestId: crypto.randomUUID(),
      }),
    ]);
    expect([append.status, checkpoint.status].sort()).toEqual(["fulfilled", "rejected"]);
    if (append.status === "fulfilled") {
      const loaded = device(await store.canvasState({ _id: args.projectId, roomId: args.roomId }));
      expect(loaded.ops(loaded.layerIds()[0])).toEqual(client.ops(client.layerIds()[0]));
      loaded.destroy();
      loaded.doc.destroy();
    }
    client.destroy();
    client.doc.destroy();
  });
});

function req(p: string, init: RequestInit & { bytes?: Uint8Array } = {}) {
  const headers = new Headers(init.headers);
  headers.set("host", "localhost:3000");
  if (init.method && init.method !== "GET") headers.set("origin", ORIGIN);
  let body = init.body;
  if (init.bytes !== undefined) {
    headers.set("content-type", "application/octet-stream");
    body = init.bytes as BodyInit;
  }
  return new Request(ORIGIN + p, { ...init, headers, body });
}

/* ----------------------------------------------------------- engine helpers */

function blank(author: string): Store {
  const s = engine.createDocStore();
  s.initialize(
    { width: 400, height: 300, background: { color: 0xffffff, transparent: false }, createdAt: 0 },
    { name: "Layer 1", createdBy: author },
  );
  return s;
}

/** A device copy loaded from `state`. */
function device(state: Uint8Array | null): Store {
  const s = engine.createDocStore();
  if (state && state.byteLength) s.applyRemoteUpdate(state);
  return s;
}

/** The local updates `fn` makes, merged. */
function change(s: Store, fn: () => void): Uint8Array {
  const sent: Uint8Array[] = [];
  const off = s.onUpdate((u, remote) => {
    if (!remote) sent.push(u);
  });
  fn();
  off();
  return sent.length ? Y.mergeUpdates(sent) : Y.mergeUpdates([]);
}

const addLayer = (s: Store, by: string) =>
  change(s, () => s.transact("local", (tx) => void tx.addLayer({ name: "L", createdBy: by })));
const deleteLayer = (s: Store, id: string) =>
  change(s, () => s.transact("local", (tx) => tx.deleteLayer(id)));
function draw(s: Store, by: string, x = 0) {
  const op = engine.lassoFillOp([x, 0, x + 50, 0, x + 50, 50, x, 50], 0x3366ff, by)!;
  return change(s, () => s.transact("local", (tx) => tx.addOp(s.layers()[0].id, op)));
}
/** A canvas with `n` live layers (one device, so the engine's own cap holds). */
function withLayers(n: number, by: string): Store {
  const s = blank(by);
  for (let i = 1; i < n; i++) addLayer(s, by);
  return s;
}
const full = (s: Store) => s.encodeDiff();

/** Two devices each adding one layer to the same `n`-layer canvas: n + 2 layers merged. */
function overLimitState(n: number, by: string) {
  const base = full(withLayers(n, by));
  const [a, b] = [device(base), device(base)];
  addLayer(a, by);
  addLayer(b, by);
  return Y.mergeUpdates([full(a), full(b)]);
}

/* ------------------------------------------------------------------- pure */

describe("counting layers (no database)", () => {
  it("keeps production room defaults unchanged and the 8 MB experiment off unless explicitly selected for Pro", () => {
    expect(store.ROOM_HISTORY_BUDGET).toEqual({
      maxRows: 10_000,
      maxStoredBytes: 2_000_000,
      maxMergedBytes: 3_000_000,
    });
    vi.stubEnv("CANVAS_PRO_CAPACITY_ENABLED", "false");
    expect(store.roomAppendBudget(true)).toBe(store.ROOM_HISTORY_BUDGET);
    vi.stubEnv("CANVAS_PRO_CAPACITY_ENABLED", "true");
    expect(store.roomAppendBudget(false)).toBe(store.ROOM_HISTORY_BUDGET);
    expect(store.roomAppendBudget(true)).toEqual({
      maxRows: 10_000,
      maxStoredBytes: 8_000_000,
      maxMergedBytes: 16_000_000,
    });
  });
  it("counts exactly as the engine does, on random edits by several devices", () => {
    for (let seed = 1; seed <= 25; seed++) {
      const rnd = engine.mulberry32(seed);
      const pick = <T>(xs: T[]) => xs[Math.floor(rnd() * xs.length)];
      const base = full(withLayers(1 + Math.floor(rnd() * 8), "u1"));
      const devices = [device(base), device(base), device(base)];
      // Fix CRDT tie-breaking as well as operation selection so a failing seed reproduces.
      devices.forEach((d, i) => {
        d.doc.clientID = seed * 10 + i + 1;
      });
      for (let step = 0; step < 120; step++) {
        const d = pick(devices);
        const r = rnd();
        try {
          if (r < 0.3) addLayer(d, "u1");
          else if (r < 0.45 && d.layers().length > 1) deleteLayer(d, pick(d.layers()).id);
          else if (r < 0.55) d.undo();
          else if (r < 0.62) d.redo();
          else if (r < 0.7 && d.layers().length > 1) {
            const id = pick(d.layers()).id;
            change(d, () => d.transact("local", (tx) => tx.moveLayer(id, 0)));
          } else if (r < 0.8) {
            const id = pick(d.layers()).id;
            change(d, () =>
              d.transact("local", (tx) => tx.updateLayer(id, { visible: rnd() < 0.5 })),
            );
          } else if (r < 0.9) draw(d, "u1", step);
          else {
            const other = pick(devices);
            if (other !== d) d.applyRemoteUpdate(other.encodeDiff(d.encodeStateVector()));
          }
        } catch (err) {
          if (!(err instanceof engine.DocValidationError)) throw err;
        }
        const inspected = engine.inspectDocumentState(full(d), { allowEmpty: true });
        expect(inspected, JSON.stringify({ seed, step, issue: inspected.issue })).toMatchObject({
          status: "valid",
        });
        expect(liveLayerCount(d.doc)).toBe(d.layerIds().length);
      }
      const merged = device(Y.mergeUpdates(devices.map(full)));
      expect(liveLayerCount(merged.doc)).toBe(merged.layerIds().length);
      expect(layersOf(full(merged))).toBe(merged.layerIds().length);
    }
  });

  it("a room canvas's first state, made on the server, has exactly 1 layer", () => {
    const first = initialCanvasUpdate({
      width: 800,
      height: 600,
      backgroundColor: "#ffffff",
      ownerId: new Types.ObjectId().toString(),
    });
    expect(layersOf(first)).toBe(1);
  });

  it("counts complete drawing and property updates without a classification exemption", () => {
    const s = withLayers(3, "u1");
    const baseline = full(s);
    expect(layersBeforeAfter(baseline, draw(s, "u1"))).toEqual({ before: 3, after: 3 });
    // The addition follows the drawing in this client's clock; include that dependency.
    const afterDrawing = full(s);
    expect(layersBeforeAfter(afterDrawing, addLayer(s, "u1"))).toEqual({ before: 3, after: 4 });
    const id = s.layers()[1].id;
    const beforeDelete = full(s);
    expect(layersBeforeAfter(beforeDelete, deleteLayer(s, id))).toEqual({ before: 4, after: 3 });
  });

  it("the floor is the smallest limit of any plan, and Pro stays at 64", () => {
    expect(LAYER_FLOOR).toBe(Math.min(FREE_LIMITS.layers, PRO_LIMITS.layers));
    expect(PRO_LIMITS.layers).toBe(64);
  });

  it("rewrites without deleted content never add layers (property), and the check refuses one that would", () => {
    for (let seed = 1; seed <= 15; seed++) {
      const rnd = engine.mulberry32(seed * 7);
      const s = withLayers(2 + Math.floor(rnd() * 10), "u1");
      for (let i = 0; i < 40; i++) {
        const r = rnd();
        if (r < 0.3 && s.layers().length > 1) deleteLayer(s, s.layers()[0].id);
        else if (r < 0.5) s.undo();
        else if (r < 0.6) s.redo();
        else draw(s, "u1", i);
      }
      const state = full(s);
      const lean = store.withoutDeletedContent(state);
      expect(layersOf(lean)).toBe(layersOf(state));
      expect(() => store.assertNoNewLayers(state, lean, "test")).not.toThrow();
    }
    const fewer = full(withLayers(2, "u1"));
    const more = full(withLayers(3, "u1"));
    expect(() => store.assertNoNewLayers(fewer, more, "test")).toThrow(/3 layers/);
  });
});

/* ---------------------------------------------------------------- database */

let db: Awaited<ReturnType<typeof startReplSet>>;
beforeAll(async () => {
  db = await startReplSet("drawtogether_canvas_store_test");
}, 120_000);
afterAll(async () => {
  await db?.stop();
});
beforeEach(async () => {
  vi.unstubAllEnvs();
  await db.reset();
  takeCanvasWrites();
});

async function person(name: string): Promise<CurrentUser> {
  const id = await makeUser(name, 1);
  return { id, name, email: `${name.toLowerCase()}@example.com`, image: null, username: null };
}
async function soloCanvas(owner: CurrentUser) {
  const p = await Project.create({
    ownerId: owner.id,
    name: "Solo",
    canvasWidth: 400,
    canvasHeight: 300,
  });
  return p._id;
}
async function save(u: CurrentUser, id: Types.ObjectId, bytes: Uint8Array) {
  currentUser.value = u;
  return updates.POST(
    req(`/api/projects/${id}/updates`, { method: "POST", bytes }),
    ctx(id.toString()),
  );
}
async function storedSolo(id: Types.ObjectId) {
  return (await store.readSoloCanvas(id))!.state;
}
/** Stores a solo canvas state as is (a fixture: e.g. one already over the limit). */
async function storeSolo(id: Types.ObjectId, state: Uint8Array) {
  const { codec, bytes } = await packState(state);
  await canvasFixture(() =>
    CanvasDoc.create({ _id: id, codec, state: bytes, rawBytes: state.byteLength, rev: 1 }),
  );
}
const gateOf = async (u: CurrentUser) =>
  ((await User.findById(u.id).lean()) as { entitlementGate?: number } | null)?.entitlementGate ?? 0;
async function errorCode(res: Response) {
  return ((await res.json()) as { error?: { code?: string } }).error?.code;
}

describe("solo canvases (every save counted exactly)", () => {
  it("Pro accepts 64 layers; expiry keeps them and drawing, but rejects a layer increase", async () => {
    const ada = await person("Pro artist");
    const { setBillingSnapshot } = await import("@/lib/billing/gate");
    await setBillingSnapshot(new Types.ObjectId(ada.id), {
      plan: "pro_monthly",
      proUntil: new Date(Date.now() + 86_400_000),
    });
    const id = await soloCanvas(ada);
    const s = withLayers(PRO_LIMITS.layers, ada.id);
    expect((await save(ada, id, full(s))).status).toBe(201);
    await setBillingSnapshot(new Types.ObjectId(ada.id), { plan: "free", proUntil: null });
    expect((await save(ada, id, draw(s, ada.id))).status).toBe(201);
    expect(layersOf(await storedSolo(id))).toBe(64);
    expect((await save(ada, id, deleteLayer(s, s.layers()[0].id))).status).toBe(201);
    expect(layersOf(await storedSolo(id))).toBe(63);
    expect((await save(ada, id, addLayer(s, ada.id))).status).toBe(403);
    expect(layersOf(await storedSolo(id))).toBe(63);
  });
  it("saves layers up to the limit; one more is refused with LAYER_LIMIT and nothing is stored", async () => {
    const ada = await person("Ada");
    const id = await soloCanvas(ada);
    const s = withLayers(LIMIT - 1, ada.id);
    expect((await save(ada, id, full(s))).status).toBe(201);
    const at63 = full(s);
    const gate = await gateOf(ada);
    // Reaching 64 needs no plan decision (every plan allows it): no gate taken.
    const sv = s.encodeStateVector();
    addLayer(s, ada.id);
    expect((await save(ada, id, s.encodeDiff(sv))).status).toBe(201);
    expect(await gateOf(ada)).toBe(gate);
    expect(layersOf(await storedSolo(id))).toBe(LIMIT);

    // Another device, offline on the 63-layer copy, also added one: 65 once merged.
    const late = device(at63);
    const lateSv = late.encodeStateVector();
    addLayer(late, ada.id);
    const res = await save(ada, id, late.encodeDiff(lateSv));
    expect(res.status).toBe(403);
    expect(await errorCode(res)).toBe("LAYER_LIMIT");
    // (Above the floor the plan is decided through the gate; the refusal aborts that
    // transaction, so the gate counter is rolled back with it.)
    expect(await gateOf(ada)).toBe(gate);
    expect(layersOf(await storedSolo(id))).toBe(LIMIT);
  });

  it("two devices racing to add the 64th layer: exactly one is stored", async () => {
    const ada = await person("Ada");
    const id = await soloCanvas(ada);
    const base = full(withLayers(LIMIT - 1, ada.id));
    expect((await save(ada, id, base)).status).toBe(201);
    const [a, b] = [device(base), device(base)];
    const sv = a.encodeStateVector();
    addLayer(a, ada.id);
    addLayer(b, ada.id);
    const results = await Promise.all([
      save(ada, id, a.encodeDiff(sv)),
      save(ada, id, b.encodeDiff(sv)),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 403]);
    expect(layersOf(await storedSolo(id))).toBe(LIMIT);
  });

  it("a canvas already over the limit keeps everything and keeps saving; only additions are refused", async () => {
    const ada = await person("Ada");
    const id = await soloCanvas(ada);
    const over = overLimitState(LIMIT - 1, ada.id); // 65
    await storeSolo(id, over);
    const d = device(over);
    expect(d.layers().length).toBe(LIMIT + 1);
    let sv = d.encodeStateVector();
    draw(d, ada.id);
    expect((await save(ada, id, d.encodeDiff(sv))).status).toBe(201); // drawing: not a rise
    expect(layersOf(await storedSolo(id))).toBe(LIMIT + 1); // nothing taken away

    sv = d.encodeStateVector();
    deleteLayer(d, d.layers()[1].id);
    expect((await save(ada, id, d.encodeDiff(sv))).status).toBe(201); // 64
    // Undo of that delete brings it back: a rise to 65, refused.
    sv = d.encodeStateVector();
    change(d, () => d.undo());
    expect(d.layers().length).toBe(LIMIT + 1);
    const res = await save(ada, id, d.encodeDiff(sv));
    expect(res.status).toBe(403);
    expect(layersOf(await storedSolo(id))).toBe(LIMIT);
  });

  it("random concurrent edits from several devices never leave more layers than the limit (property)", async () => {
    let refused = 0;
    for (let seed = 1; seed <= 4; seed++) {
      await db.reset();
      takeCanvasWrites();
      const ada = await person(`Ada${seed}`);
      const id = await soloCanvas(ada);
      expect((await save(ada, id, full(withLayers(LIMIT - 4, ada.id)))).status).toBe(201);
      const rnd = engine.mulberry32(seed * 101);
      for (let round = 0; round < 5; round++) {
        const server = await storedSolo(id);
        const devices = [device(server), device(server), device(server)];
        const sv = devices[0].encodeStateVector();
        for (const d of devices) {
          for (let i = 0; i < 3; i++) {
            const r = rnd();
            try {
              if (r < 0.5) addLayer(d, ada.id);
              else if (r < 0.65 && d.layers().length > 1) deleteLayer(d, d.layers()[0].id);
              else if (r < 0.8) d.undo();
              else draw(d, ada.id, i);
            } catch (err) {
              if (!(err instanceof engine.DocValidationError)) throw err;
            }
          }
        }
        const res = await Promise.all(devices.map((d) => save(ada, id, d.encodeDiff(sv))));
        for (const r of res) {
          expect([201, 403]).toContain(r.status);
          if (r.status === 403) refused++;
        }
        expect(layersOf(await storedSolo(id))).toBeLessThanOrEqual(LIMIT);
      }
    }
    expect(refused).toBeGreaterThan(0); // the property was exercised at the limit
  });
});

describe("room canvases (every update validated under the owner gate)", () => {
  async function room(owner: CurrentUser) {
    const roomId = new Types.ObjectId();
    const project = await Project.create({
      ownerId: owner.id,
      roomId,
      name: "Room",
      canvasWidth: 400,
      canvasHeight: 300,
    });
    return { projectId: project._id, roomId };
  }
  async function append(
    where: { projectId: Types.ObjectId; roomId: Types.ObjectId },
    owner: CurrentUser,
    update: Uint8Array,
  ) {
    return store.appendRoomUpdate({
      ...where,
      ownerId: new Types.ObjectId(owner.id),
      userId: owner.id,
      update,
      opIds: [],
    });
  }
  const roomState = (projectId: Types.ObjectId) =>
    store.canvasState({ _id: projectId, roomId: new Types.ObjectId() });

  it("read-triggered compaction never inflates already compressed history and preserves its exact state", async () => {
    const owner = await person("Compressed history"),
      w = await room(owner),
      s = blank(owner.id);
    const updates = [full(s)];
    const points = Array.from({ length: 256 }, (_, j) => [
      Math.round(800 + 240 * Math.cos((j * 2 * Math.PI) / 256)),
      Math.round(800 + 240 * Math.sin((j * 2 * Math.PI) / 256)),
    ]).flat();
    for (let i = 0; i < store.COMPACT_AT; i++) {
      // Substantial compressible geometry reproduces the measured compressed→raw growth;
      // tiny rectangles mostly measure the overhead of individual codec frames.
      const op = {
        ...engine.lassoFillOp([70, 70, 130, 70, 130, 130, 70, 130], 0x3366ff, owner.id)!,
        pts: points,
        bbox: [70, 70, 60, 60] as [number, number, number, number],
      };
      updates.push(change(s, () => s.transact("local", (tx) => tx.addOp(s.layerIds()[0], op))));
    }
    const merged = engine.mergeDocumentUpdates(updates);
    const packed = await Promise.all(updates.map(packState));
    const beforeBytes = packed.reduce((sum, row) => sum + row.bytes.byteLength, 0);
    expect(beforeBytes).toBeLessThan(merged.byteLength); // reproduces raw-snapshot inflation
    await canvasFixture(() =>
      CanvasUpdate.insertMany(packed.map((row) => ({ ...w, update: row.bytes, codec: row.codec }))),
    );
    expect(Buffer.from((await roomState(w.projectId))!)).toEqual(Buffer.from(merged));
    const rows = await CanvasUpdate.find({ projectId: w.projectId });
    expect(rows).toHaveLength(1);
    expect(rows[0].codec).toBeTruthy();
    expect(Buffer.from(rows[0].update).byteLength).toBeLessThanOrEqual(beforeBytes);
    const { unpackState } = await import("@/lib/sync/codec");
    expect(Buffer.from(await unpackState(rows[0].codec!, Buffer.from(rows[0].update)))).toEqual(
      Buffer.from(merged),
    );
    s.destroy();
    s.doc.destroy();
  });

  it("retains known deleted image binaries and row identities until an approved undo/epoch policy exists", async () => {
    const owner = await person("Image history");
    const w = await room(owner),
      s = blank(owner.id),
      imageLayers: string[] = [];
    for (let i = 0; i < 4; i++) {
      const prepared = await engine.prepareBlob(new Uint8Array(pngPatch(i + 1)), "patch");
      s.transact("local", (tx) => {
        const layer = tx.addLayer({ name: `Image ${i}`, kind: "image", createdBy: owner.id });
        imageLayers.push(layer);
        tx.putBlobRef(prepared.hash, prepared.ref);
        tx.addOp(layer, {
          v: 1,
          id: engine.newId(),
          by: owner.id,
          t: i,
          bbox: [0, 0, 48, 48],
          k: "raster",
          place: { patch: prepared.hash, at: [0, 0] },
        });
      });
    }
    const stateBeforeDelete = full(s);
    for (const id of imageLayers) deleteLayer(s, id);
    await canvasFixture(() =>
      CanvasUpdate.insertMany([
        { ...w, update: Buffer.from(full(s)) },
        ...Array.from({ length: store.COMPACT_AT }, () => ({ ...w, update: Buffer.from([0, 0]) })),
      ]),
    );
    const snapshot = async () =>
      (await CanvasUpdate.find({ projectId: w.projectId }).sort({ _id: 1 })).map((r) => ({
        id: r._id.toString(),
        bytes: Buffer.from(r.update),
      }));
    const original = await snapshot();
    expect(original[0].bytes.byteLength).toBeGreaterThan(30_000);
    expect(original.every((row) => row.bytes.byteLength > 0)).toBe(true);
    expect(await store.canvasCleanupStatus(w.projectId)).toBe("preserve");
    const deletedState = (await roomState(w.projectId))!; // read triggers the real compaction boundary
    expect(layersOf(deletedState)).toBe(1);
    expect(await store.archiveRoomCanvas(w.projectId)).toBeNull();
    expect(Buffer.from(store.withoutDeletedContent(deletedState))).toEqual(
      Buffer.from(deletedState),
    );
    expect(await snapshot()).toEqual(original);
    const beforeUndo = s.encodeStateVector();
    imageLayers.forEach(() => expect(s.undo()).toBe(true));
    await append(w, owner, s.encodeDiff(beforeUndo));
    const reconnect = device(await roomState(w.projectId));
    expect(reconnect.layers()).toHaveLength(5);
    expect(reconnect.doc.getMap("blobs").size).toBe(4);
    expect(engine.inspectDocumentState(full(reconnect)).status).toBe("valid");
    const beforeRedo = s.encodeStateVector();
    imageLayers.forEach(() => expect(s.redo()).toBe(true));
    await append(w, owner, s.encodeDiff(beforeRedo));
    const offline = device(stateBeforeDelete);
    offline.applyRemoteUpdate((await roomState(w.projectId))!);
    expect(offline.layers()).toHaveLength(1);
    expect(offline.doc.getMap("blobs").size).toBe(4);
    for (const doc of [s, reconnect, offline]) {
      doc.destroy();
      doc.doc.destroy();
    }
  });

  it("drawing and layer changes both take the gate and validate their resulting state", async () => {
    const ada = await person("Ada");
    const w = await room(ada);
    const s = withLayers(LIMIT - 1, ada.id);
    await append(w, ada, full(s));
    const at63 = full(s);
    const gate = await gateOf(ada);
    await append(w, ada, draw(s, ada.id));
    expect(await gateOf(ada)).toBe(gate + 1);
    await append(w, ada, addLayer(s, ada.id)); // 64: allowed, counted under the gate
    expect(await gateOf(ada)).toBe(gate + 2);
    // Someone else's copy from before that addition adds one too: 65 once merged.
    await expect(append(w, ada, addLayer(device(at63), ada.id))).rejects.toMatchObject({
      code: "LAYER_LIMIT",
    });
    expect(layersOf(await roomState(w.projectId))).toBe(LIMIT);
  });

  it("concurrent layer additions from several people: the total never passes the limit", async () => {
    const ada = await person("Ada");
    const w = await room(ada);
    const base = full(withLayers(LIMIT - 2, ada.id));
    await append(w, ada, base);
    const adds = Array.from({ length: 5 }, () => addLayer(device(base), ada.id));
    const results = await Promise.allSettled(adds.map((u) => append(w, ada, u)));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(2);
    for (const r of results) {
      if (r.status === "rejected") expect(r.reason).toMatchObject({ code: "LAYER_LIMIT" });
    }
    expect(layersOf(await roomState(w.projectId))).toBe(LIMIT);
  });

  it("keeps repeated delivery idempotent in the persisted document", async () => {
    const ada = await person("Ada");
    const w = await room(ada);
    const s = blank(ada.id);
    await append(w, ada, full(s));
    const update = draw(s, ada.id);
    await append(w, ada, update);
    await append(w, ada, update); // A retry after the response was lost.
    const opened = device(await roomState(w.projectId));
    expect(opened.layers()).toHaveLength(1);
    expect(opened.ops(opened.layerIds()[0])).toHaveLength(1);
    expect(engine.inspectDocument(opened.doc).status).toBe("valid");
    // Storage is append-only, not an exactly-once transport; Yjs deduplicates the state.
    expect(await CanvasUpdate.countDocuments({ projectId: w.projectId })).toBe(3);
  });

  it("undo of a layer delete past the limit is refused, though it carries no layer marker", async () => {
    const ada = await person("Ada");
    const w = await room(ada);
    const s = withLayers(LIMIT, ada.id);
    await append(w, ada, full(s));
    await append(w, ada, deleteLayer(s, s.layers()[3].id)); // 63
    const other = device(await roomState(w.projectId));
    await append(w, ada, addLayer(other, ada.id)); // 64 again
    await expect(
      append(
        w,
        ada,
        change(s, () => s.undo()),
      ),
    ).rejects.toMatchObject({
      code: "LAYER_LIMIT",
    });
    expect(layersOf(await roomState(w.projectId))).toBe(LIMIT);
  });

  it.each([false, true])(
    "validates dependency resolution in either delivery order (reversed=%s)",
    async (reversed) => {
      const ada = await person("Ada");
      const w = await room(ada);
      const base = full(withLayers(LIMIT - 1, ada.id));
      await append(w, ada, base);
      const delayed = device(base);
      const drawing = draw(delayed, ada.id);
      const addition = addLayer(delayed, ada.id);
      await append(w, ada, addLayer(device(base), ada.id));
      const count = await CanvasUpdate.countDocuments({ projectId: w.projectId });
      if (reversed) {
        await append(w, ada, drawing);
        await expect(append(w, ada, addition)).rejects.toMatchObject({ code: "LAYER_LIMIT" });
      } else {
        // Out-of-order legitimate changes may remain pending, but activation is always checked.
        await append(w, ada, addition);
        await expect(append(w, ada, drawing)).rejects.toMatchObject({ code: "LAYER_LIMIT" });
      }
      expect(layersOf(await roomState(w.projectId))).toBe(LIMIT);
      expect(await CanvasUpdate.countDocuments({ projectId: w.projectId })).toBe(count + 1);
    },
  );

  it("accepts pending changes once their dependencies produce a valid in-limit state", async () => {
    const ada = await person("Ada");
    const w = await room(ada);
    const base = full(withLayers(LIMIT - 1, ada.id));
    await append(w, ada, base);
    const delayed = device(base);
    const drawing = draw(delayed, ada.id);
    const addition = addLayer(delayed, ada.id);
    await append(w, ada, addition);
    await append(w, ada, drawing);
    expect(layersOf(await roomState(w.projectId))).toBe(LIMIT);
  });

  it("evaluates delayed undo restoration against the complete resulting state", async () => {
    const ada = await person("Ada");
    const w = await room(ada);
    const s = withLayers(LIMIT, ada.id);
    deleteLayer(s, s.layerIds()[1]);
    await append(w, ada, full(s));
    await append(w, ada, addLayer(device(full(s)), ada.id));
    const op = engine.lassoFillOp([0, 0, 20, 0, 20, 20], 0, ada.id)!;
    const drawing = change(s, () =>
      s.doc.transact(() => {
        const first = s.doc.getMap<Y.Map<unknown>>("layers").get(s.layerIds()[0])!;
        (first.get("ops") as Y.Array<unknown>).push([op]);
      }, "untracked-drawing"),
    );
    const restoration = change(s, () => s.undo());
    // Intermediate delivery can be rejected as incomplete or accepted as pending. In
    // either case no accepted sequence may activate a 65th layer.
    const first = await Promise.allSettled([append(w, ada, restoration)]);
    if (first[0].status === "fulfilled") {
      await expect(append(w, ada, drawing)).rejects.toMatchObject({ code: "LAYER_LIMIT" });
    } else {
      expect(first[0].reason).toMatchObject({ code: "INVALID_CANVAS_STRUCTURE" });
      await append(w, ada, drawing);
      await expect(append(w, ada, restoration)).rejects.toMatchObject({ code: "LAYER_LIMIT" });
    }
    expect(layersOf(await roomState(w.projectId))).toBe(LIMIT);
  });

  it("serializes concurrent drawing and additions without losing accepted operations", async () => {
    const ada = await person("Ada");
    const w = await room(ada);
    const base = full(withLayers(LIMIT - 1, ada.id));
    await append(w, ada, base);
    const results = await Promise.allSettled([
      append(w, ada, draw(device(base), ada.id)),
      append(w, ada, addLayer(device(base), ada.id)),
      append(w, ada, addLayer(device(base), ada.id)),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(2);
    const opened = device(await roomState(w.projectId));
    expect(opened.layers()).toHaveLength(LIMIT);
    expect(opened.layers().reduce((n, l) => n + opened.ops(l.id).length, 0)).toBe(1);
  });

  it("rejects malformed layer values, required fields and operations without persisting", async () => {
    const ada = await person("Ada");
    const w = await room(ada);
    const base = full(blank(ada.id));
    await append(w, ada, base);
    const cases: ((s: Store) => void)[] = [
      (s) => s.doc.getMap("layers").set(s.layerIds()[0], 1),
      (s) => s.doc.getMap<Y.Map<unknown>>("layers").get(s.layerIds()[0])!.delete("ops"),
      (s) => s.doc.getMap<Y.Map<unknown>>("layers").get(s.layerIds()[0])!.set("deleted", {}),
      (s) =>
        (
          s.doc
            .getMap<Y.Map<unknown>>("layers")
            .get(s.layerIds()[0])!
            .get("ops") as Y.Array<unknown>
        ).push([{ id: "AAAAAAAAAAAAAAAA", k: "stroke", v: 1, by: ada.id }]),
    ];
    const gate = await gateOf(ada);
    const count = await CanvasUpdate.countDocuments({ projectId: w.projectId });
    for (const edit of cases) {
      const s = device(base);
      edit(s);
      await expect(append(w, ada, full(s))).rejects.toMatchObject({
        code: "INVALID_CANVAS_STRUCTURE",
      });
      expect(Buffer.from(await roomState(w.projectId))).toEqual(Buffer.from(base));
      expect(await gateOf(ada)).toBe(gate);
      expect(await CanvasUpdate.countDocuments({ projectId: w.projectId })).toBe(count);
    }
  });

  it("preserves malformed stored bytes and refuses ordinary repair attempts and rewrites", async () => {
    const ada = await person("Ada");
    const w = await room(ada);
    const s = blank(ada.id);
    const id = s.layerIds()[0];
    const map = s.doc.getMap<Y.Map<unknown>>("layers").get(id)!;
    map.delete("name");
    const original = Buffer.from(full(s));
    await canvasFixture(() => CanvasUpdate.create({ ...w, update: original }));
    map.set("name", "Repaired");
    await expect(append(w, ada, full(s))).rejects.toMatchObject({
      code: "CANVAS_RECOVERY_REQUIRED",
    });
    await expect(store.archiveRoomCanvas(w.projectId)).rejects.toMatchObject({
      code: "CANVAS_RECOVERY_REQUIRED",
    });
    await expect(roomState(w.projectId)).rejects.toMatchObject({
      code: "CANVAS_RECOVERY_REQUIRED",
    });
    const rows = await CanvasUpdate.find({ projectId: w.projectId });
    expect(rows).toHaveLength(1);
    expect(Buffer.from(rows[0].update)).toEqual(original);
  });

  it("allows non-increasing changes to valid grandfathered room content", async () => {
    const ada = await person("Ada");
    const w = await room(ada);
    const original = overLimitState(LIMIT - 1, ada.id);
    await canvasFixture(() => CanvasUpdate.create({ ...w, update: Buffer.from(original) }));
    const s = device(original);
    await append(w, ada, draw(s, ada.id));
    expect(layersOf(await roomState(w.projectId))).toBe(LIMIT + 1);
    await append(w, ada, deleteLayer(s, s.layerIds()[1]));
    await expect(
      append(
        w,
        ada,
        change(s, () => s.undo()),
      ),
    ).rejects.toMatchObject({ code: "LAYER_LIMIT" });
    expect(layersOf(await roomState(w.projectId))).toBe(LIMIT);
  });

  it("repeats the owner decision and state read after a transient transaction interruption", async () => {
    const ada = await person("Ada");
    const w = await room(ada);
    const gate = vi.spyOn(User, "findOneAndUpdate");
    const find = vi.spyOn(CanvasUpdate, "find").mockImplementationOnce(() => {
      throw new mongoose.mongo.MongoServerError({
        message: "test retry",
        code: 112,
        errorLabels: ["TransientTransactionError"],
      });
    });
    try {
      await append(w, ada, full(blank(ada.id)));
      expect(find.mock.calls.length).toBeGreaterThanOrEqual(2);
      expect(gate.mock.calls.length).toBeGreaterThanOrEqual(2);
      expect(await CanvasUpdate.countDocuments({ projectId: w.projectId })).toBe(1);
    } finally {
      find.mockRestore();
      gate.mockRestore();
    }
  });

  it("rejects missing or mismatched owners before an append", async () => {
    const ada = await person("Ada");
    const bo = await person("Bo");
    const w = await room(ada);
    await expect(append(w, bo, full(blank(bo.id)))).rejects.toMatchObject({ status: 404 });
    await User.deleteOne({ _id: ada.id });
    await expect(append(w, ada, full(blank(ada.id)))).rejects.toMatchObject({ status: 404 });
    expect(await CanvasUpdate.countDocuments({ projectId: w.projectId })).toBe(0);
  });

  it("rolls back an interrupted compaction and then compacts the same valid history", async () => {
    const ada = await person("Ada");
    const w = await room(ada);
    const state = full(blank(ada.id));
    await canvasFixture(() =>
      CanvasUpdate.insertMany(
        Array.from({ length: store.COMPACT_AT + 1 }, () => ({ ...w, update: Buffer.from(state) })),
      ),
    );
    const gate = await gateOf(ada);
    const deletion = vi.spyOn(CanvasUpdate, "deleteMany").mockImplementationOnce(() => {
      throw new Error("compaction interrupted");
    });
    try {
      expect(layersOf(await roomState(w.projectId))).toBe(1);
      expect(await CanvasUpdate.countDocuments({ projectId: w.projectId })).toBe(
        store.COMPACT_AT + 1,
      );
      expect(await gateOf(ada)).toBe(gate);
    } finally {
      deletion.mockRestore();
    }
    expect(layersOf(await roomState(w.projectId))).toBe(1);
    expect(await CanvasUpdate.countDocuments({ projectId: w.projectId })).toBe(1);
  });
});

describe("room history cost (F6: host-owned canvas, budget, update-path compaction)", () => {
  async function hostRoom(host: CurrentUser) {
    const roomId = new Types.ObjectId();
    const project = await Project.create({
      ownerId: host.id,
      roomId,
      name: "Shared",
      canvasWidth: 400,
      canvasHeight: 300,
    });
    return { projectId: project._id, roomId };
  }
  /** A player's stroke on the host's canvas: the owner gate is the host's, `by` the player's. */
  const stroke = (
    w: { projectId: Types.ObjectId; roomId: Types.ObjectId },
    host: CurrentUser,
    player: CurrentUser,
    update: Uint8Array,
  ) =>
    store.appendRoomUpdate({
      ...w,
      ownerId: new Types.ObjectId(host.id),
      userId: player.id,
      update,
      opIds: [],
    });
  const opsOn = (state: Uint8Array) => {
    const opened = device(state);
    return opened.layers().reduce((n, l) => n + opened.ops(l.id).length, 0);
  };
  const roomState = (projectId: Types.ObjectId) =>
    store.canvasState({ _id: projectId, roomId: new Types.ObjectId() });
  const rowsOf = (projectId: Types.ObjectId) => CanvasUpdate.countDocuments({ projectId });

  for (const players of [4, 6, 8]) {
    it(`${players} players drawing at once on one host-owned canvas: every stroke is stored once`, async () => {
      const host = await person("Host");
      const crowd = await Promise.all(
        Array.from({ length: players }, (_, i) => person(`Player${i}`)),
      );
      const w = await hostRoom(host);
      const base = full(blank(host.id));
      await stroke(w, host, host, base);
      const hostGate = await gateOf(host);
      const playerGates = await Promise.all(crowd.map(gateOf));

      const updates = crowd.map((p, i) => draw(device(base), p.id, i * 60));
      const results = await Promise.allSettled(crowd.map((p, i) => stroke(w, host, p, updates[i])));

      expect(results.filter((r) => r.status === "rejected")).toEqual([]);
      // Every append took the host's gate exactly once; aborted retries left no increment.
      expect(await gateOf(host)).toBe(hostGate + players);
      expect(await Promise.all(crowd.map(gateOf))).toEqual(playerGates);
      expect(await rowsOf(w.projectId)).toBe(players + 1);
      const state = await roomState(w.projectId);
      expect(opsOn(state)).toBe(players);
      expect(layersOf(state)).toBe(1);
    });
  }

  it("compacts from the update path while 8 players draw past COMPACT_AT, keeping every stroke", async () => {
    const host = await person("Host");
    const crowd = await Promise.all(Array.from({ length: 8 }, (_, i) => person(`Player${i}`)));
    const w = await hostRoom(host);
    const base = full(blank(host.id));
    await canvasFixture(() =>
      CanvasUpdate.insertMany(
        Array.from({ length: store.COMPACT_AT }, () => ({ ...w, update: Buffer.from(base) })),
      ),
    );
    const results = await Promise.allSettled(
      crowd.map((p, i) => stroke(w, host, p, draw(device(base), p.id, i * 60))),
    );
    expect(results.filter((r) => r.status === "rejected")).toEqual([]);
    // The append that left COMPACT_AT + 1 rows compacted them; later appends stay separate.
    const rows = await rowsOf(w.projectId);
    expect(rows).toBeGreaterThanOrEqual(1);
    expect(rows).toBeLessThanOrEqual(crowd.length + 1);
    expect(await CanvasUpdate.countDocuments({ projectId: w.projectId, compacted: true })).toBe(1);
    expect(opsOn(await roomState(w.projectId))).toBe(crowd.length);
  });

  it("decides update-path compaction once per COMPACT_RETRY_EVERY rows past COMPACT_AT", () => {
    const at = store.COMPACT_AT;
    const every = store.COMPACT_RETRY_EVERY;
    expect(store.compactsAfterAppend(at)).toBe(false);
    expect(store.compactsAfterAppend(at + 1)).toBe(true);
    expect(store.compactsAfterAppend(at + 2)).toBe(false);
    expect(store.compactsAfterAppend(at + 1 + every)).toBe(true);
    const hits = Array.from({ length: 10 * every }, (_, i) => at + 1 + i).filter(
      store.compactsAfterAppend,
    );
    expect(hits).toHaveLength(10);
  });

  async function withBudget<T>(
    budget: Partial<typeof store.ROOM_HISTORY_BUDGET>,
    fn: () => Promise<T>,
  ) {
    const saved = { ...store.ROOM_HISTORY_BUDGET };
    Object.assign(store.ROOM_HISTORY_BUDGET, budget);
    try {
      return await fn();
    } finally {
      Object.assign(store.ROOM_HISTORY_BUDGET, saved);
    }
  }

  it("refuses an append past the stored-bytes budget before merging, storing nothing", async () => {
    const host = await person("Host");
    const player = await person("Player");
    const w = await hostRoom(host);
    const base = full(blank(host.id));
    await canvasFixture(() =>
      CanvasUpdate.insertMany(
        Array.from({ length: 3 }, () => ({ ...w, update: Buffer.from(base) })),
      ),
    );
    // The budget is checked in the database, before history rows are even fetched.
    const fetches = vi.spyOn(CanvasUpdate, "find");
    try {
      await withBudget({ maxStoredBytes: base.byteLength * 3 }, async () => {
        await expect(stroke(w, host, player, draw(device(base), player.id))).rejects.toMatchObject({
          status: 413,
          code: "CANVAS_HISTORY_TOO_LARGE",
        });
      });
      expect(fetches).not.toHaveBeenCalled();
    } finally {
      fetches.mockRestore();
    }
    expect(await rowsOf(w.projectId)).toBe(3);
    // Reading is unaffected; the saved artwork is unchanged.
    expect(layersOf(await roomState(w.projectId))).toBe(1);
  });

  it("refuses an append past the row budget, storing nothing; within budget it is accepted", async () => {
    const host = await person("Host");
    const player = await person("Player");
    const w = await hostRoom(host);
    const base = full(blank(host.id));
    await stroke(w, host, host, base);
    await stroke(w, host, player, draw(device(base), player.id, 0));
    await withBudget({ maxRows: 2 }, async () => {
      await expect(
        stroke(w, host, player, draw(device(base), player.id, 60)),
      ).rejects.toMatchObject({ status: 413, code: "CANVAS_HISTORY_TOO_LARGE" });
    });
    expect(await rowsOf(w.projectId)).toBe(2);
    await withBudget({ maxRows: 3 }, () =>
      stroke(w, host, player, draw(device(base), player.id, 60)),
    );
    expect(await rowsOf(w.projectId)).toBe(3);
  });

  it("says how full the history is after each append and on read, as a share of the budget", async () => {
    const host = await person("Host");
    const player = await person("Player");
    const w = await hostRoom(host);
    const base = full(blank(host.id));
    await stroke(w, host, host, base);
    const huge = 1_000_000_000;
    // Rows set the figure here: 2 of 4 rows is half full.
    await withBudget({ maxRows: 4, maxStoredBytes: huge, maxMergedBytes: huge }, async () => {
      const appended = await stroke(w, host, player, draw(device(base), player.id));
      expect(appended).toMatchObject({ historyUsed: 0.5 });
      expect(appended.id).toMatch(/^[a-f0-9]{24}$/);
      const merged = await roomState(w.projectId);
      expect(await store.roomHistoryUsed(w.projectId, merged.byteLength)).toBe(0.5);
    });
    // Stored bytes set it here: the two rows fill a budget of four times their size a quarter.
    const [size] = await CanvasUpdate.aggregate<{ bytes: number }>([
      { $match: { projectId: w.projectId } },
      { $group: { _id: null, bytes: { $sum: { $binarySize: "$update" } } } },
    ]);
    await withBudget({ maxRows: huge, maxStoredBytes: size.bytes * 4, maxMergedBytes: huge }, () =>
      expect(store.roomHistoryUsed(w.projectId, 1)).resolves.toBe(0.25),
    );
    // Merged bytes set it here, and a canvas past the budget reads past 1.
    await withBudget({ maxRows: huge, maxStoredBytes: huge, maxMergedBytes: 100 }, () =>
      expect(store.roomHistoryUsed(w.projectId, 150)).resolves.toBe(1.5),
    );
    expect(store.historyUsed({ rows: 0, bytes: 0, mergedBytes: 0 })).toBe(0);
    // Rounded down, never up: 0.799 of the budget is not yet 0.8.
    expect(
      store.historyUsed({
        rows: 0,
        bytes: 0.799 * store.ROOM_HISTORY_BUDGET.maxStoredBytes,
        mergedBytes: 0,
      }),
    ).toBe(0.79);
  });

  it("refuses an append whose merged history passes the merged-bytes budget", async () => {
    const host = await person("Host");
    const player = await person("Player");
    const w = await hostRoom(host);
    const base = full(blank(host.id));
    await stroke(w, host, host, base);
    await withBudget({ maxMergedBytes: 1 }, async () => {
      await expect(stroke(w, host, player, draw(device(base), player.id))).rejects.toMatchObject({
        code: "CANVAS_HISTORY_TOO_LARGE",
      });
    });
    expect(await rowsOf(w.projectId)).toBe(1);
  });

  async function withCeiling<T>(
    ceiling: Partial<typeof store.ROOM_REWRITE_CEILING>,
    fn: () => Promise<T>,
  ) {
    const saved = { ...store.ROOM_REWRITE_CEILING };
    Object.assign(store.ROOM_REWRITE_CEILING, ceiling);
    try {
      return await fn();
    } finally {
      Object.assign(store.ROOM_REWRITE_CEILING, saved);
    }
  }

  it("compaction skips (never refuses or rewrites) a history past the rewrite ceiling", async () => {
    const host = await person("Host");
    const w = await hostRoom(host);
    const base = full(blank(host.id));
    await canvasFixture(() =>
      CanvasUpdate.insertMany(
        Array.from({ length: store.COMPACT_AT + 1 }, () => ({ ...w, update: Buffer.from(base) })),
      ),
    );
    await withCeiling({ maxStoredBytes: base.byteLength }, async () => {
      expect(layersOf(await roomState(w.projectId))).toBe(1);
    });
    expect(await rowsOf(w.projectId)).toBe(store.COMPACT_AT + 1);
    await withCeiling({ maxMergedBytes: 1 }, async () => {
      expect(layersOf(await roomState(w.projectId))).toBe(1);
    });
    expect(await rowsOf(w.projectId)).toBe(store.COMPACT_AT + 1);
    expect(layersOf(await roomState(w.projectId))).toBe(1); // within the ceiling: compacts now
    expect(await rowsOf(w.projectId)).toBe(1);
  });

  it("archive packing skips a history past the rewrite ceiling, writing nothing", async () => {
    const host = await person("Host");
    const w = await hostRoom(host);
    const base = full(blank(host.id));
    await canvasFixture(() =>
      CanvasUpdate.insertMany(
        Array.from({ length: 3 }, () => ({ ...w, update: Buffer.from(base) })),
      ),
    );
    await withCeiling({ maxStoredBytes: base.byteLength }, async () => {
      expect(await store.archiveRoomCanvas(w.projectId)).toBeNull();
    });
    expect(await rowsOf(w.projectId)).toBe(3);
    // sanitizeFilter refuses query operators here, so check the rows themselves.
    const rows = await CanvasUpdate.find({ projectId: w.projectId }).lean();
    expect(rows.filter((r) => r.codec)).toEqual([]);
  });

  it("a canvas over the append budget still compacts on read; appends stay refused until it fits", async () => {
    const host = await person("Host");
    const player = await person("Player");
    const w = await hostRoom(host);
    const base = full(blank(host.id));
    await canvasFixture(() =>
      CanvasUpdate.insertMany(
        Array.from({ length: store.COMPACT_AT + 1 }, () => ({ ...w, update: Buffer.from(base) })),
      ),
    );
    // Room for the compacted canvas and one stroke, far below the stored history.
    const fits = base.byteLength * 4;
    await withBudget({ maxStoredBytes: fits }, async () => {
      await expect(stroke(w, host, player, draw(device(base), player.id))).rejects.toMatchObject({
        status: 413,
        code: "CANVAS_HISTORY_TOO_LARGE",
      });
      expect(await rowsOf(w.projectId)).toBe(store.COMPACT_AT + 1);
      // Reading compacts it, although it is over the append budget.
      expect(layersOf(await roomState(w.projectId))).toBe(1);
      expect(await rowsOf(w.projectId)).toBe(1);
      expect(await CanvasUpdate.countDocuments({ projectId: w.projectId, compacted: true })).toBe(
        1,
      );
      // Back under the budget, the same stroke is accepted and kept.
      await stroke(w, host, player, draw(device(base), player.id));
    });
    expect(await rowsOf(w.projectId)).toBe(2);
    expect(opsOn(await roomState(w.projectId))).toBe(1);
  });

  it("a canvas over the append budget can still be packed by maintenance", async () => {
    const host = await person("Host");
    const w = await hostRoom(host);
    const base = full(blank(host.id));
    await canvasFixture(() =>
      CanvasUpdate.insertMany(
        Array.from({ length: 3 }, () => ({ ...w, update: Buffer.from(base) })),
      ),
    );
    await withBudget({ maxStoredBytes: base.byteLength, maxMergedBytes: 1 }, async () => {
      const packed = await store.archiveRoomCanvas(w.projectId);
      expect(packed).toMatchObject({ rows: 3 });
      expect(packed!.bytesAfter).toBeLessThan(packed!.bytesBefore);
    });
    expect(await rowsOf(w.projectId)).toBe(1);
    expect(layersOf(await roomState(w.projectId))).toBe(1);
  });
});

describe("duplicating a canvas (E3)", () => {
  async function dup(u: CurrentUser, id: Types.ObjectId) {
    currentUser.value = u;
    return duplicate.POST(
      req(`/api/projects/${id}/duplicate`, { method: "POST" }),
      ctx(id.toString()),
    );
  }

  it("copies a canvas within the limit, artwork included", async () => {
    const ada = await person("Ada");
    const id = await soloCanvas(ada);
    expect((await save(ada, id, full(withLayers(LIMIT, ada.id)))).status).toBe(201);
    const res = await dup(ada, id);
    expect(res.status).toBe(201);
    const copyId = new Types.ObjectId(
      ((await res.json()) as { project: { id: string } }).project.id,
    );
    expect(layersOf(await storedSolo(copyId))).toBe(LIMIT);
  });

  it("refuses a canvas with more layers than the new owner's limit, and creates nothing", async () => {
    const ada = await person("Ada");
    const id = await soloCanvas(ada);
    await storeSolo(id, overLimitState(LIMIT - 1, ada.id));
    const projects = await Project.countDocuments({});
    const count = (await User.findById(ada.id).lean())!.projectCount;
    const res = await dup(ada, id);
    expect(res.status).toBe(403);
    expect(await errorCode(res)).toBe("LAYER_LIMIT");
    expect(await Project.countDocuments({})).toBe(projects);
    expect((await User.findById(ada.id).lean())!.projectCount).toBe(count);
  });
});

describe("only the canvas store writes canvas state", () => {
  it("every store write runs in its own category, as seen by the driver", async () => {
    const ada = await person("Ada");
    const id = await soloCanvas(ada);
    const owner = new Types.ObjectId(ada.id);
    const s = blank(ada.id);
    await store.saveSoloState({ projectId: id, ownerId: owner, userId: ada.id, update: full(s) });
    const w = { projectId: new Types.ObjectId(), roomId: new Types.ObjectId() };
    await Project.create({
      _id: w.projectId,
      roomId: w.roomId,
      ownerId: owner,
      name: "Room",
      canvasWidth: 400,
      canvasHeight: 300,
    });
    await mongoose.connection.transaction((session) =>
      store.seedRoomCanvases(
        [
          {
            ...w,
            by: owner,
            width: 400,
            height: 300,
            backgroundColor: "#ffffff",
            createdAt: new Date(),
          },
        ],
        session,
      ),
    );
    await store.appendRoomUpdate({
      ...w,
      ownerId: owner,
      userId: ada.id,
      update: draw(device(await store.canvasState({ _id: w.projectId, roomId: w.roomId })), ada.id),
      opIds: [],
    });
    await store.archiveRoomCanvas(w.projectId);
    await store.clearCanvasAuthor(owner);
    await store.deleteCanvasState(id);
    const seen = takeCanvasWrites();
    expect(seen.every((x) => x.ctx !== null)).toBe(true);
    const byFn = new Map(seen.map((x) => [x.ctx!.fn, x.ctx!.category]));
    expect(Object.fromEntries(byFn)).toEqual({
      saveSoloState: "gated",
      seedRoomCanvases: "fixed",
      appendRoomUpdate: "gated",
      archiveRoomCanvas: "non-increasing",
      clearCanvasAuthor: "metadata",
      deleteCanvasState: "delete",
    });
  });

  it("Mongoose writes outside the store are refused and write nothing", async () => {
    const id = new Types.ObjectId();
    const doc = { _id: id, codec: "zstd" as const, state: Buffer.from([1]), rawBytes: 1, rev: 1 };
    const row = { projectId: id, update: Buffer.from([0, 0]) };
    const attempts: (() => Promise<unknown>)[] = [
      () => CanvasDoc.create(doc),
      () => CanvasDoc.insertMany([doc]),
      () => CanvasDoc.bulkWrite([{ insertOne: { document: doc } }]),
      () => CanvasDoc.updateOne({ _id: id }, { $set: { rev: 2 } }, { upsert: true }),
      () => CanvasDoc.findOneAndUpdate({ _id: id }, { $set: { rev: 2 } }, { upsert: true }),
      () => CanvasDoc.findByIdAndUpdate(id, { $set: { rev: 2 } }, { upsert: true }),
      () => CanvasDoc.replaceOne({ _id: id }, doc, { upsert: true }),
      () => CanvasDoc.deleteOne({ _id: id }),
      () => CanvasUpdate.create(row),
      () => CanvasUpdate.updateMany({}, { $set: { by: null } }),
      () => CanvasUpdate.deleteMany({}),
      () => CanvasUpdate.findOneAndDelete({}),
      () => CanvasUpdate.aggregate([{ $match: {} }, { $out: "canvasupdates_copy" }]).exec(),
    ];
    for (const attempt of attempts) {
      await expect(attempt()).rejects.toBeInstanceOf(CanvasWriteOutsideStoreError);
    }
    expect(await CanvasDoc.countDocuments({})).toBe(0);
    expect(await CanvasUpdate.countDocuments({})).toBe(0);
    expect(takeCanvasWrites()).toEqual([]); // refused before reaching the server
  });

  it("raw driver writes skip Mongoose hooks, but command monitoring catches them", async () => {
    await CanvasDoc.collection.insertOne({ _id: new Types.ObjectId(), raw: true } as never);
    const seen = takeCanvasWrites();
    expect(seen).toEqual([{ command: "insert", collection: "canvasdocs", ctx: null }]);
  });

  it("a second copy of the guard module (one per Next.js route bundle) shares the context", async () => {
    vi.resetModules();
    const copy = await import("@/lib/sync/canvas-write-guard");
    vi.resetModules();
    const id = new Types.ObjectId();
    // The model's hooks were installed by the first copy; the write context comes from the second.
    await copy.runCanvasWrite("test-fixture", "copy", () =>
      CanvasDoc.create({ _id: id, codec: "zstd", state: Buffer.from([1]), rawBytes: 1, rev: 1 }),
    );
    expect(await CanvasDoc.countDocuments({ _id: id })).toBe(1);
    expect(takeCanvasWrites().map((w) => w.ctx?.fn)).toEqual(["copy"]);
  });

  it("test fixtures can't be written outside tests", async () => {
    vi.stubEnv("VITEST", "");
    await expect(runCanvasWrite("test-fixture", "x", () => 1)).rejects.toThrow(
      /only be written in tests/,
    );
    vi.unstubAllEnvs();
  });

  it("lint refuses canvas models, the guard and raw canvas collections outside the store", async () => {
    const cwd = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
    const eslint = new ESLint({ cwd });
    const lint = async (file: string, code: string) =>
      (await eslint.lintText(code, { filePath: path.join(cwd, file) }))[0].messages
        .filter((m) => m.ruleId?.startsWith("no-restricted"))
        .map((m) => m.ruleId);
    const bad = [
      'import { CanvasDoc } from "@/models/CanvasDoc";\nexport const x = CanvasDoc;\n',
      'import { CanvasUpdate } from "../../models/CanvasUpdate";\nexport const x = CanvasUpdate;\n',
      'import { runCanvasWrite } from "@/lib/sync/canvas-write-guard";\nexport const x = runCanvasWrite;\n',
    ];
    for (const code of bad) {
      expect(await lint("lib/projects/c2-lint-fixture.ts", code)).toContain(
        "no-restricted-imports",
      );
    }
    const raw = [
      'declare const db: { collection(n: string): unknown };\nexport const x = db.collection("canvasupdates");\n',
      "declare const CanvasDoc: { collection: unknown };\nexport const x = CanvasDoc.collection;\n",
      'declare const db: { collection(n: string): unknown };\nconst n = "canvasdocs";\nexport const x = db.collection(n);\n',
    ];
    for (const code of raw) {
      expect(await lint("app/api/c2-lint-fixture.ts", code)).toContain("no-restricted-syntax");
    }
    expect(await lint("lib/sync/canvas-store.ts", bad[0])).toEqual([]);
    expect(
      await lint(
        "scripts/c2-lint-fixture.mjs",
        'export const x = (db) => db.collection("canvasdocs");\n',
      ),
    ).toContain("no-restricted-syntax");
  });
});
