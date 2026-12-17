import { gzipSync, gunzipSync } from "node:zlib";
import { Types } from "mongoose";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import type { CurrentUser } from "@/lib/auth/session";
import { CanvasDoc } from "@/models/CanvasDoc";
import { Project } from "@/models/Project";
import { canvasFixture, makeUser, startReplSet } from "./helpers/replset";

/**
 * Solo canvases saved online: the whole Yjs document, merged on the server and stored
 * losslessly compressed (zstd) in `canvasdocs`. Real route handlers against an isolated
 * replica set; only the session is faked.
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

const sync = await import("@/app/api/projects/[id]/sync/route");
const updates = await import("@/app/api/projects/[id]/updates/route");
const duplicate = await import("@/app/api/projects/[id]/duplicate/route");
const item = await import("@/app/api/projects/[id]/route");
const engine = await import("@drawtogether/engine");
const { packState } = await import("@/lib/sync/codec");

const ORIGIN = "http://localhost:3000";
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
type Store = ReturnType<typeof engine.createDocStore>;

function req(path: string, init: RequestInit & { bytes?: Uint8Array } = {}) {
  const headers = new Headers(init.headers);
  headers.set("host", "localhost:3000");
  if (init.method && init.method !== "GET") headers.set("origin", ORIGIN);
  let body = init.body;
  if (init.bytes !== undefined) {
    headers.set("content-type", "application/octet-stream");
    body = init.bytes as BodyInit;
  }
  return new Request(ORIGIN + path, { ...init, headers, body });
}

async function user(name: string): Promise<CurrentUser> {
  const id = await makeUser(name, 1);
  return { id, name, email: `${name.toLowerCase()}@example.com`, image: null, username: null };
}
const as = (u: CurrentUser) => (currentUser.value = u);

async function soloCanvas(owner: CurrentUser) {
  const p = await Project.create({
    ownerId: owner.id,
    name: "Solo",
    canvasWidth: 400,
    canvasHeight: 300,
  });
  return p._id.toString();
}

/** A device's copy, loaded through /sync (`headers` with gzip: the raw reply only). */
async function open(u: CurrentUser, id: string, headers?: HeadersInit) {
  as(u);
  const res = await sync.POST(
    req(`/api/projects/${id}/sync`, { method: "POST", bytes: new Uint8Array(), headers }),
    ctx(id),
  );
  expect(res.status).toBe(200);
  const store = engine.createDocStore();
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.byteLength && !res.headers.get("x-body-encoding")) store.applyRemoteUpdate(bytes);
  return { store, res, bytes };
}

function blank(author: string) {
  const s = engine.createDocStore();
  s.initialize(
    { width: 400, height: 300, background: { color: 0xffffff, transparent: false }, createdAt: 0 },
    { name: "Layer 1", createdBy: author },
  );
  return s;
}

function draw(store: Store, author: string, x = 0) {
  const op = engine.lassoFillOp([x, 0, x + 50, 0, x + 50, 50, x, 50], 0x3366ff, author)!;
  store.transact("local", (tx) => tx.addOp(store.layers()[0].id, op));
  return op.id;
}

async function save(u: CurrentUser, id: string, bytes: Uint8Array, headers?: HeadersInit) {
  as(u);
  return updates.POST(
    req(`/api/projects/${id}/updates`, { method: "POST", bytes, headers }),
    ctx(id),
  );
}

const opIds = (s: Store) => s.layers().flatMap((l) => s.ops(l.id).map((o) => o.id));

let db: Awaited<ReturnType<typeof startReplSet>>;
beforeAll(async () => {
  db = await startReplSet("drawtogether_canvas_save_test");
}, 120_000);
afterAll(async () => {
  await db?.stop();
});
beforeEach(async () => {
  await db.reset();
});

describe("solo canvases are saved online", () => {
  it("rejects malformed new state and preserves existing malformed state for recovery", async () => {
    const ada = await user("Ada");
    const id = await soloCanvas(ada);
    const s = blank(ada.id);
    const map = s.doc.getMap<Y.Map<unknown>>("layers").get(s.layerIds()[0])!;
    map.delete("ops");
    const malformed = s.encodeDiff();
    const bad = await save(ada, id, malformed);
    expect(bad.status).toBe(400);
    expect((await bad.json()).error.code).toBe("INVALID_CANVAS_STRUCTURE");
    expect(await CanvasDoc.findById(id)).toBeNull();

    const { codec, bytes } = await packState(malformed);
    await canvasFixture(() =>
      CanvasDoc.create({ _id: id, codec, state: bytes, rawBytes: malformed.byteLength, rev: 1 }),
    );
    map.set("ops", new Y.Array());
    const repaired = await save(ada, id, s.encodeDiff());
    expect(repaired.status).toBe(409);
    expect((await repaired.json()).error.code).toBe("CANVAS_RECOVERY_REQUIRED");
    as(ada);
    const read = await sync.POST(
      req(`/api/projects/${id}/sync`, {
        method: "POST",
        bytes: new Uint8Array(),
      }),
      ctx(id),
    );
    expect(read.status).toBe(409);
    expect((await read.json()).error.code).toBe("CANVAS_RECOVERY_REQUIRED");
    const copied = await duplicate.POST(
      req(`/api/projects/${id}/duplicate`, { method: "POST" }),
      ctx(id),
    );
    expect(copied.status).toBe(409);
    expect(await Project.countDocuments({ ownerId: ada.id })).toBe(1);
    const stored = await CanvasDoc.findById(id);
    expect(stored!.rev).toBe(1);
    expect(Buffer.from(stored!.state)).toEqual(bytes);
  });

  it("saves the whole drawing compressed, and another device opens it exactly", async () => {
    const ada = await user("Ada");
    const id = await soloCanvas(ada);
    // Nothing saved yet: an empty update.
    const first = await open(ada, id);
    expect(Y.decodeUpdate(first.bytes).structs).toHaveLength(0);

    const device = blank(ada.id);
    for (let i = 0; i < 40; i++) draw(device, ada.id, i * 5);
    expect((await save(ada, id, device.encodeDiff())).status).toBe(201);

    const row = await CanvasDoc.findById(id); // not lean: `state` as a Buffer
    expect(row).toMatchObject({ codec: "zstd", rev: 1 });
    expect(row!.rawBytes).toBe(Y.encodeStateAsUpdate(device.doc).byteLength);
    expect(row!.state.length).toBeLessThan(row!.rawBytes); // compressed

    const other = await open(ada, id);
    expect(opIds(other.store).sort()).toEqual(opIds(device).sort());
    // Lossless: the reopened document is byte-for-byte the same state.
    expect(Y.encodeStateVector(other.store.doc)).toEqual(Y.encodeStateVector(device.doc));
    // …and a copy that's up to date gets nothing.
    as(ada);
    const again = await sync.POST(
      req(`/api/projects/${id}/sync`, {
        method: "POST",
        bytes: other.store.encodeStateVector(),
      }),
      ctx(id),
    );
    expect(Y.decodeUpdate(new Uint8Array(await again.arrayBuffer())).structs).toHaveLength(0);
  });

  it("carries no history figure: the room history budget doesn't apply to solo canvases", async () => {
    const ada = await user("Ada");
    const id = await soloCanvas(ada);
    expect((await open(ada, id)).res.headers.get("X-History-Used")).toBeNull();
    const device = blank(ada.id);
    draw(device, ada.id);
    const res = await save(ada, id, device.encodeDiff());
    expect(res.status).toBe(201);
    expect(await res.json()).not.toHaveProperty("historyUsed");
    expect((await open(ada, id)).res.headers.get("X-History-Used")).toBeNull();
  });

  it("merges saves from two devices, even at the same moment", async () => {
    const ada = await user("Ada");
    const id = await soloCanvas(ada);
    const laptop = blank(ada.id);
    draw(laptop, ada.id);
    expect((await save(ada, id, laptop.encodeDiff())).status).toBe(201);
    const phone = (await open(ada, id)).store;

    const sent: Uint8Array[] = [];
    phone.onUpdate((u, remote) => !remote && sent.push(u));
    const laptopSent: Uint8Array[] = [];
    laptop.onUpdate((u, remote) => !remote && laptopSent.push(u));
    for (let i = 1; i <= 4; i++) {
      draw(phone, ada.id, i * 60);
      draw(laptop, ada.id, i * 60 + 30);
    }
    const results = await Promise.all([
      ...sent.map((u) => save(ada, id, u)),
      ...laptopSent.map((u) => save(ada, id, u)),
    ]);
    expect(results.map((r) => r.status)).toEqual(results.map(() => 201));
    const merged = (await open(ada, id)).store;
    expect(new Set(opIds(merged))).toEqual(new Set([...opIds(phone), ...opIds(laptop)]));
    expect((await CanvasDoc.findById(id).lean())!.rev).toBe(1 + sent.length + laptopSent.length);
  });

  it("takes gzipped saves and sends large canvases gzipped", async () => {
    const ada = await user("Ada");
    const id = await soloCanvas(ada);
    const device = blank(ada.id);
    for (let i = 0; i < 200; i++) draw(device, ada.id, i);
    const raw = device.encodeDiff();
    const res = await save(ada, id, new Uint8Array(gzipSync(raw)), { "X-Body-Encoding": "gzip" });
    expect(res.status).toBe(201);
    const got = await open(ada, id, { "X-Accept-Body-Encoding": "gzip" });
    expect(got.res.headers.get("x-body-encoding")).toBe("gzip");
    const plain = engine.createDocStore();
    plain.applyRemoteUpdate(new Uint8Array(gunzipSync(got.bytes)));
    expect(opIds(plain)).toHaveLength(200);

    expect(
      (await save(ada, id, new Uint8Array([1, 2, 3]), { "X-Body-Encoding": "gzip" })).status,
    ).toBe(400);
    expect((await save(ada, id, raw, { "X-Body-Encoding": "zip" })).status).toBe(400);
    expect((await save(ada, id, new Uint8Array([9, 9, 9, 9]))).status).toBe(400);
  });

  it("refuses a gzip bomb before unpacking it all", async () => {
    const ada = await user("Ada");
    const id = await soloCanvas(ada);
    const bomb = gzipSync(new Uint8Array(40 * 1024 * 1024)); // 40 MB of zeros, ~40 KB zipped
    const res = await save(ada, id, new Uint8Array(bomb), { "X-Body-Encoding": "gzip" });
    expect(res.status).toBe(413);
    expect(await CanvasDoc.countDocuments()).toBe(0);
  });

  it("lets viewers read but not save, and hides the canvas from strangers", async () => {
    const ada = await user("Ada");
    const vi_ = await user("Vi");
    const eve = await user("Eve");
    const id = await soloCanvas(ada);
    const device = blank(ada.id);
    draw(device, ada.id);
    await save(ada, id, device.encodeDiff());
    await Project.updateOne(
      { _id: id },
      {
        $push: {
          collaborators: {
            userId: new Types.ObjectId(vi_.id),
            role: "viewer",
            addedBy: new Types.ObjectId(ada.id),
          },
        },
      },
    );
    expect(opIds((await open(vi_, id)).store)).toHaveLength(1);
    const theirs = blank(vi_.id);
    draw(theirs, vi_.id);
    expect((await save(vi_, id, theirs.encodeDiff())).status).toBe(403);
    expect((await save(eve, id, theirs.encodeDiff())).status).toBe(404);
    as(eve);
    const peek = await sync.POST(
      req(`/api/projects/${id}/sync`, { method: "POST", bytes: new Uint8Array() }),
      ctx(id),
    );
    expect(peek.status).toBe(404);
  });

  it("duplicates copy the artwork; deleting forever removes it", async () => {
    const ada = await user("Ada");
    const id = await soloCanvas(ada);
    const device = blank(ada.id);
    draw(device, ada.id);
    draw(device, ada.id, 100);
    await save(ada, id, device.encodeDiff());

    as(ada);
    const res = await duplicate.POST(
      req(`/api/projects/${id}/duplicate`, { method: "POST" }),
      ctx(id),
    );
    expect(res.status).toBe(201);
    const { project } = (await res.json()) as {
      project: { id: string; drawingStartedAt: string | null };
    };
    expect(project.drawingStartedAt).not.toBeNull();
    expect(opIds((await open(ada, project.id)).store).sort()).toEqual(opIds(device).sort());

    as(ada);
    await item.DELETE(req(`/api/projects/${project.id}`, { method: "DELETE" }), ctx(project.id));
    const purge = await item.DELETE(
      req(`/api/projects/${project.id}?permanent=true`, { method: "DELETE" }),
      ctx(project.id),
    );
    expect(purge.status).toBe(204);
    expect(await CanvasDoc.findById(project.id)).toBeNull();
    expect(await CanvasDoc.findById(id)).not.toBeNull(); // the original keeps its own
  });
});
