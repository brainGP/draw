import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import type { CurrentUser } from "@/lib/auth/session";
import { MAX_PROJECTS_PER_USER } from "@/lib/projects/constants";
import { CanvasUpdate } from "@/models/CanvasUpdate";
import { Project } from "@/models/Project";
import { Room } from "@/models/Room";
import { RoomLive } from "@/models/RoomLive";
import { makeUser, startReplSet } from "./helpers/replset";

/**
 * Draw-together rooms through the real route handlers against an isolated replica set:
 * codes, joining, starting (canvases and their first state), the relay's turn rules, the
 * author check, ending, live slices and the change-stream hub. Only the session is faked.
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
const live = await import("@/app/api/rooms/[id]/live/route");
const realtimeTicket = await import("@/app/api/rooms/[id]/realtime/route");
const liveGrant = await import("@/app/api/rooms/[id]/live-grant/route");
// The realtime service's own checks (apps/realtime): what Next.js signs, it must accept.
const rtTicket = await import("../../realtime/src/ticket");
const sync = await import("@/app/api/projects/[id]/sync/route");
const projectList = await import("@/app/api/projects/route");
const updates = await import("@/app/api/projects/[id]/updates/route");
const engine = await import("@drawtogether/engine");
const { ROOM_HISTORY_BUDGET } = await import("@/lib/sync/canvas-store");
const { roomHub } = await import("@/lib/sync/hub");
const { roomBus } = await import("@/lib/realtime/bus");
const { clearLiveRooms, cachedLiveRoom, forgetLiveRoom, LIVE_ROOM_CACHE_MS } =
  await import("@/lib/rooms/live-room-cache");
type BusEvent = import("@/lib/realtime/bus").BusEvent;

const ORIGIN = "http://localhost:3000";
const ctx = (id = "") => ({ params: Promise.resolve({ id }) });
const noParams = { params: Promise.resolve({}) } as never;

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
async function user(name: string, projectCount = 0): Promise<U> {
  const id = await makeUser(name, projectCount);
  return { id, name, email: `${name.toLowerCase()}@example.com`, image: null, username: null };
}
function as(u: U) {
  currentUser.value = u;
}

type RoomJson = {
  id: string;
  code: string;
  status: string;
  round: number;
  totalRounds: number;
  roundEndsAt: string | null;
  settings: { roundSeconds: number };
  participants: { userId: string; canvasId: string | null; color: string }[];
};

async function createRoom(host: U, json: Record<string, unknown>) {
  as(host);
  const res = await rooms.POST(req("/api/rooms", { method: "POST", json }), noParams);
  expect(res.status).toBe(201);
  return ((await res.json()) as { room: RoomJson }).room;
}
async function joinRoom(u: U, code: string) {
  as(u);
  return join.POST(req("/api/rooms/join", { method: "POST", json: { code } }), noParams);
}
async function act(u: U, roomId: string, json: Record<string, unknown>) {
  as(u);
  return item.PATCH(req(`/api/rooms/${roomId}`, { method: "PATCH", json }), ctx(roomId));
}
async function started(host: U, roomId: string) {
  const res = await act(host, roomId, { action: "start" });
  expect(res.status).toBe(200);
  return ((await res.json()) as { room: RoomJson }).room;
}

/** A local copy of a room canvas, loaded through /sync like the browser does. */
async function openCanvas(u: U, projectId: string) {
  as(u);
  const res = await sync.POST(
    req(`/api/projects/${projectId}/sync`, { method: "POST", bytes: new Uint8Array() }),
    ctx(projectId),
  );
  expect(res.status).toBe(200);
  const store = engine.createDocStore();
  store.applyRemoteUpdate(new Uint8Array(await res.arrayBuffer()));
  return store;
}

/** Adds a filled shape by `author` and returns the Yjs update it made. */
function drawShape(store: ReturnType<typeof engine.createDocStore>, author: string, x = 0) {
  const sent: Uint8Array[] = [];
  const off = store.onUpdate((u, remote) => {
    if (!remote) sent.push(u);
  });
  const op = engine.lassoFillOp([x, 0, x + 100, 0, x + 100, 100, x, 100], 0xff0000, author)!;
  const layer = store.layers()[0].id;
  store.transact("local", (tx) => tx.addOp(layer, op));
  off();
  return { update: Y.mergeUpdates(sent), opId: op.id };
}

async function push(u: U, projectId: string, bytes: Uint8Array) {
  as(u);
  return updates.POST(
    req(`/api/projects/${projectId}/updates`, { method: "POST", bytes }),
    ctx(projectId),
  );
}

let db: Awaited<ReturnType<typeof startReplSet>>;
beforeAll(async () => {
  db = await startReplSet("drawtogether_rooms_test");
}, 120_000);
afterAll(async () => {
  await db?.stop();
});
beforeEach(async () => {
  await db.reset();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("creating and joining", () => {
  it("makes a readable code and lets a friend join with it, typed loosely", async () => {
    const ada = await user("Ada");
    const bo = await user("Bo");
    const room = await createRoom(ada, { mode: "shared" });
    expect(room.code).toMatch(/^[A-HJKMNP-Z2-9]{8}$/);
    expect(room.participants).toHaveLength(1);

    const typed = `  ${room.code.slice(0, 4).toLowerCase()}-${room.code.slice(4)} `;
    const res = await joinRoom(bo, typed);
    expect(res.status).toBe(200);
    const joined = ((await res.json()) as { room: RoomJson }).room;
    expect(joined.participants.map((p) => p.userId)).toEqual([ada.id, bo.id]);
    // Everyone gets their own colour.
    expect(new Set(joined.participants.map((p) => p.color)).size).toBe(2);
    // Joining again changes nothing.
    expect(
      ((await (await joinRoom(bo, room.code)).json()) as { room: RoomJson }).room.participants,
    ).toHaveLength(2);
  });

  it("refuses malformed and unknown codes, and hides rooms from outsiders", async () => {
    const ada = await user("Ada");
    const eve = await user("Eve");
    const room = await createRoom(ada, { mode: "shared" });
    expect((await joinRoom(eve, "nope")).status).toBe(400);
    expect((await joinRoom(eve, "AAAA-AAAA")).status).toBe(404);
    as(eve);
    expect((await item.GET(req(`/api/rooms/${room.id}`), ctx(room.id))).status).toBe(404);
    expect((await act(eve, room.id, { action: "start" })).status).toBe(404);
  });

  it("needs a signed-in user", async () => {
    currentUser.value = null;
    const res = await rooms.POST(
      req("/api/rooms", { method: "POST", json: { mode: "relay" } }),
      noParams,
    );
    expect(res.status).toBe(401);
  });

  it("only the host starts, and a relay needs two people", async () => {
    const ada = await user("Ada");
    const bo = await user("Bo");
    const room = await createRoom(ada, { mode: "relay" });
    expect((await act(ada, room.id, { action: "start" })).status).toBe(409);
    await joinRoom(bo, room.code);
    expect((await act(bo, room.id, { action: "start" })).status).toBe(403);
    // After the start, a relay room takes no one new (others ask the host: below).
    await started(ada, room.id);
    const cy = await user("Cy");
    expect((await joinRoom(cy, room.code)).status).toBe(409);
  });

  it("names the person without free canvas slots and starts nothing", async () => {
    const ada = await user("Ada");
    const full = await user("Full", MAX_PROJECTS_PER_USER);
    const room = await createRoom(ada, { mode: "side-by-side" });
    await joinRoom(full, room.code);
    const res = await act(ada, room.id, { action: "start" });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: { message: string } }).error.message).toContain("Full");
    expect(await Project.countDocuments({})).toBe(0);
    expect((await Room.findById(room.id).lean())!.status).toBe("lobby");
  });
});

describe("rooms close when nothing happens (and their codes with them)", () => {
  const HOUR = 3_600_000;
  const DAY = 24 * HOUR;
  /** How long from now until the room closes, in hours (rounded). */
  const closesIn = async (roomId: string) =>
    Math.round(((await Room.findById(roomId).lean())!.expiresAt.getTime() - Date.now()) / HOUR);

  it("a waiting room closes a day after the last thing that happened in it", async () => {
    const [ada, bo] = [await user("Ada"), await user("Bo")];
    const room = await createRoom(ada, { mode: "shared" });
    expect(await closesIn(room.id)).toBe(24);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 10 * HOUR });
    expect((await joinRoom(bo, room.code)).status).toBe(200); // something happened: a day again
    expect(await closesIn(room.id)).toBe(24);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 5 * HOUR });
    expect((await act(ada, room.id, { action: "settings", name: "Art club" })).status).toBe(200);
    expect(await closesIn(room.id)).toBe(24);
  });

  it("a started room stays a month after its last stroke; drawing pushes it back once a day", async () => {
    const [ada, bo] = [await user("Ada"), await user("Bo")];
    const room = await createRoom(ada, { mode: "shared" });
    expect((await joinRoom(bo, room.code)).status).toBe(200);
    const canvas = (await started(ada, room.id)).participants[0].canvasId!;
    expect(await closesIn(room.id)).toBe(30 * 24);
    const store = await openCanvas(bo, canvas);
    const writes = async () => (await Room.findById(room.id).lean())!.expiresAt.getTime();
    const before = await writes();
    // Drawing a few hours later: the close is still more than 29 days away, so no write.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 5 * HOUR });
    expect((await push(bo, canvas, drawShape(store, bo.id).update)).status).toBe(201);
    expect(await writes()).toBe(before);
    // Two days later: within a day of the old close's slack, so it moves to a month from now.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 2 * DAY });
    expect((await push(bo, canvas, drawShape(store, bo.id, 200).update)).status).toBe(201);
    expect(await closesIn(room.id)).toBe(30 * 24);
  });

  it("an ended room stays a week for its gallery; playing again makes it a waiting room", async () => {
    const [ada, bo] = [await user("Ada"), await user("Bo")];
    const room = await createRoom(ada, { mode: "battle" });
    expect((await joinRoom(bo, room.code)).status).toBe(200);
    await started(ada, room.id);
    expect((await act(ada, room.id, { action: "end" })).status).toBe(200);
    expect(await closesIn(room.id)).toBe(7 * 24);
    expect((await act(ada, room.id, { action: "again" })).status).toBe(200);
    expect(await closesIn(room.id)).toBe(24);
  });
});

describe("Shared with me: one card per room", () => {
  type Item = {
    id: string;
    name: string;
    roomId: string | null;
    roomMode: string | null;
    owner: { id: string; username: string | null };
    group: { name: string; mine: boolean }[] | null;
  };
  const shared = async (u: U, qs = "") => {
    as(u);
    const res = await projectList.GET(req(`/api/projects?scope=shared${qs}`), noParams);
    expect(res.status).toBe(200);
    return (await res.json()) as { items: Item[]; nextCursor: string | null };
  };

  it("groups a room's drawings into one card, keeps canvases shared outside rooms, pages whole rooms", async () => {
    const [ada, bo, cy] = [await user("Ada"), await user("Bo"), await user("Cy")];
    // Room 1: Bo hosts, Ada and Cy join: Ada sees Bo's and Cy's drawings.
    const one = await createRoom(bo, { mode: "side-by-side" });
    for (const u of [ada, cy]) expect((await joinRoom(u, one.code)).status).toBe(200);
    await started(bo, one.id);
    // Room 2: just Bo and Ada.
    const two = await createRoom(bo, { mode: "side-by-side" });
    expect((await joinRoom(ada, two.code)).status).toBe(200);
    await started(bo, two.id);
    // A canvas Bo shared with Ada outside any room.
    const solo = await Project.create({
      name: "Bo's sketch",
      ownerId: bo.id,
      canvasWidth: 800,
      canvasHeight: 600,
      collaborators: [{ userId: ada.id, role: "viewer", addedBy: bo.id }],
    });

    const all = await shared(ada);
    expect(all.items).toHaveLength(3);
    const byRoom = (id: string) => all.items.filter((i) => i.roomId === id);
    expect(byRoom(one.id)).toHaveLength(1);
    expect(byRoom(two.id)).toHaveLength(1);
    const card = byRoom(one.id)[0];
    expect(card.roomMode).toBe("side-by-side");
    expect(card.group?.map((m) => m.name).sort()).toEqual(["Bo", "Cy"]);
    expect(card.group?.every((m) => !m.mine)).toBe(true);
    expect(byRoom(two.id)[0].group).toBeNull(); // one drawing: an ordinary card
    expect(all.items.find((i) => i.id === solo._id.toString())?.roomId).toBeNull();

    // One card per page: three pages, every card once, no room split.
    const seen: string[] = [];
    let cursor = "";
    for (let i = 0; i < 4; i++) {
      const page = await shared(
        ada,
        `&limit=1${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
      );
      seen.push(...page.items.map((p) => p.roomId ?? p.id));
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }
    expect(seen.sort()).toEqual([one.id, two.id, solo._id.toString()].sort());
    for (const sort of ["name", "created"]) {
      const s = await shared(ada, `&sort=${sort}`);
      expect(s.items.map((p) => p.roomId ?? p.id).sort()).toEqual(seen);
    }

    // Search still works on the names.
    expect((await shared(ada, "&q=sketch")).items.map((i) => i.name)).toEqual(["Bo's sketch"]);
    // The host sees Ada's and Cy's from room 1 as one card, and Ada's from room 2.
    expect((await shared(bo)).items).toHaveLength(2);
  });
});

describe("shared canvas", () => {
  it("everyone edits one canvas; a late joiner can draw too", async () => {
    const ada = await user("Ada");
    const bo = await user("Bo");
    const room = await createRoom(ada, { mode: "shared", canvasWidth: 800, canvasHeight: 600 });
    await joinRoom(bo, room.code);
    const live = await started(ada, room.id);
    const canvasId = live.participants[0].canvasId!;
    expect(live.participants.every((p) => p.canvasId === canvasId)).toBe(true);

    // The server made the first state: both copies agree on size and the one first layer.
    const a = await openCanvas(ada, canvasId);
    const b = await openCanvas(bo, canvasId);
    expect(a.meta).toMatchObject({ width: 800, height: 600 });
    expect(b.layers().map((l) => l.id)).toEqual(a.layers().map((l) => l.id));

    const { update } = drawShape(b, bo.id);
    expect((await push(bo, canvasId, update)).status).toBe(201);

    // A late joiner asks; once the host lets them in they can draw too.
    const cy = await user("Cy");
    expect((await joinRoom(cy, room.code)).status).toBe(202);
    expect((await act(ada, room.id, { action: "admit", userId: cy.id })).status).toBe(200);
    expect((await joinRoom(cy, room.code)).status).toBe(200);
    const c = await openCanvas(cy, canvasId);
    expect(c.ops(c.layers()[0].id)).toHaveLength(1);
    expect((await push(cy, canvasId, drawShape(c, cy.id, 200).update)).status).toBe(201);
  });

  it("says how full a shared canvas's history is when it's opened and with each stroke", async () => {
    const ada = await user("Ada");
    const bo = await user("Bo");
    const room = await createRoom(ada, { mode: "shared" });
    await joinRoom(bo, room.code);
    const canvasId = (await started(ada, room.id)).participants[0].canvasId!;
    const saved = { ...ROOM_HISTORY_BUDGET };
    // Rows set the figure here (the first state is one row): 1 of 4 rows is a quarter full.
    Object.assign(ROOM_HISTORY_BUDGET, { maxRows: 4 });
    try {
      as(bo);
      const opened = await sync.POST(
        req(`/api/projects/${canvasId}/sync`, { method: "POST", bytes: new Uint8Array() }),
        ctx(canvasId),
      );
      expect(opened.status).toBe(200);
      expect(opened.headers.get("X-History-Used")).toBe("0.25");
      const b = engine.createDocStore();
      b.applyRemoteUpdate(new Uint8Array(await opened.arrayBuffer()));
      const res = await push(bo, canvasId, drawShape(b, bo.id).update);
      expect(res.status).toBe(201);
      expect(await res.json()).toMatchObject({ historyUsed: 0.5 });
    } finally {
      Object.assign(ROOM_HISTORY_BUDGET, saved);
    }
  });

  it("refuses strokes in someone else's name, but lets a removed stroke come back", async () => {
    const ada = await user("Ada");
    const bo = await user("Bo");
    const room = await createRoom(ada, { mode: "shared" });
    await joinRoom(bo, room.code);
    const canvasId = (await started(ada, room.id)).participants[0].canvasId!;

    const a = await openCanvas(ada, canvasId);
    const forged = drawShape(a, bo.id);
    const res = await push(ada, canvasId, forged.update);
    expect(res.status).toBe(403);

    // Bo's own stroke is stored; re-inserting it (an undo of a removal) by Ada is a restore.
    const b = await openCanvas(bo, canvasId);
    const mine = drawShape(b, bo.id, 300);
    expect((await push(bo, canvasId, mine.update)).status).toBe(201);
    const c = await openCanvas(ada, canvasId);
    // Ada removes it (deletions carry no author)…
    const removed: Uint8Array[] = [];
    const off = c.onUpdate((u, remote) => {
      if (!remote) removed.push(u);
    });
    c.transact("local", (tx) => tx.removeOp(c.layers()[0].id, mine.opId));
    off();
    expect((await push(ada, canvasId, Y.mergeUpdates(removed))).status).toBe(201);
    // …and undo brings the same op back, still in Bo's name.
    const restore = drawShapeWithId(c, bo.id, mine.opId);
    expect((await push(ada, canvasId, restore)).status).toBe(201);
  });

  it("rejects bytes that aren't an update", async () => {
    const ada = await user("Ada");
    const room = await createRoom(ada, { mode: "shared" });
    const canvasId = (await started(ada, room.id)).participants[0].canvasId!;
    expect((await push(ada, canvasId, new Uint8Array([9, 9, 9, 9, 9]))).status).toBe(400);
    // Solo canvases are saved too now: test/canvas-save-api.test.ts.
  });
});

/** Like drawShape but reusing an existing op id (what an undo of a removal re-inserts). */
function drawShapeWithId(
  store: ReturnType<typeof engine.createDocStore>,
  author: string,
  id: string,
) {
  const sent: Uint8Array[] = [];
  const off = store.onUpdate((u, remote) => {
    if (!remote) sent.push(u);
  });
  const op = { ...engine.lassoFillOp([0, 0, 50, 0, 50, 50], 0x00ff00, author)!, id };
  store.transact("local", (tx) => tx.addOp(store.layers()[0].id, op));
  off();
  return Y.mergeUpdates(sent);
}

describe("side by side", () => {
  it("each person draws only on their own canvas and sees the others", async () => {
    const ada = await user("Ada");
    const bo = await user("Bo");
    const room = await createRoom(ada, { mode: "side-by-side" });
    await joinRoom(bo, room.code);
    const live = await started(ada, room.id);
    const [adaCanvas, boCanvas] = live.participants.map((p) => p.canvasId!);
    expect(adaCanvas).not.toBe(boCanvas);

    const b = await openCanvas(bo, adaCanvas); // can view
    expect((await push(bo, adaCanvas, drawShape(b, bo.id).update)).status).toBe(403);
    const own = await openCanvas(bo, boCanvas);
    expect((await push(bo, boCanvas, drawShape(own, bo.id).update)).status).toBe(201);
    const p = await Project.findById(adaCanvas).lean();
    expect(p!.ownerId.toString()).toBe(ada.id);
  });
});

describe("relay game", () => {
  async function relay(minutes = 5) {
    const ada = await user("Ada");
    const bo = await user("Bo");
    const cy = await user("Cy");
    const room = await createRoom(ada, { mode: "relay", roundMinutes: minutes });
    await joinRoom(bo, room.code);
    await joinRoom(cy, room.code);
    const live = await started(ada, room.id);
    const canvases = live.participants.map((p) => p.canvasId!);
    return { ada, bo, cy, room: live, canvases };
  }

  it("turns can be counted in seconds (30 s at least)", async () => {
    const ada = await user("Ada");
    as(ada);
    const tooShort = await rooms.POST(
      req("/api/rooms", { method: "POST", json: { mode: "relay", roundSeconds: 29 } }),
      noParams,
    );
    expect(tooShort.status).toBe(400);
    const room = await createRoom(ada, { mode: "relay", roundSeconds: 30 });
    expect(room.settings.roundSeconds).toBe(30);
    // The host changes it in the waiting room.
    const res = await act(ada, room.id, { action: "settings", roundSeconds: 45 });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { room: RoomJson }).room.settings.roundSeconds).toBe(45);
    // Older clients still send minutes.
    const old = await createRoom(ada, { mode: "relay", roundMinutes: 2 });
    expect(old.settings.roundSeconds).toBe(120);
    const bo = await user("Bo");
    await joinRoom(bo, room.code);
    const t0 = Date.now();
    const live = await started(ada, room.id);
    const left = Date.parse(live.roundEndsAt!) - t0;
    expect(left).toBeGreaterThan(40_000);
    expect(left).toBeLessThan(50_000);
  });

  it("everyone starts on their own canvas, then the canvases rotate", async () => {
    const { ada, bo, cy, room, canvases } = await relay();
    expect(room.totalRounds).toBe(3);
    // Round 0: own canvas only.
    const a0 = await openCanvas(ada, canvases[0]);
    expect((await push(ada, canvases[0], drawShape(a0, ada.id).update)).status).toBe(201);
    const b0 = await openCanvas(bo, canvases[0]);
    const notYours = await push(bo, canvases[0], drawShape(b0, bo.id).update);
    expect(notYours.status).toBe(403);
    expect(((await notYours.json()) as { error: { code: string } }).error.code).toBe(
      "NOT_YOUR_TURN",
    );

    // Host: next round. Ada → Bo's canvas, Bo → Cy's, Cy → Ada's.
    const next = await act(ada, room.id, { action: "next" });
    expect(((await next.json()) as { room: RoomJson }).room.round).toBe(1);
    const c1 = await openCanvas(cy, canvases[0]);
    expect((await push(cy, canvases[0], drawShape(c1, cy.id, 200).update)).status).toBe(201);
    const a1 = await openCanvas(ada, canvases[1]);
    expect((await push(ada, canvases[1], drawShape(a1, ada.id).update)).status).toBe(201);
    // Ada's last stroke on her own canvas still lands just after the swap…
    const late = await openCanvas(ada, canvases[0]);
    expect((await push(ada, canvases[0], drawShape(late, ada.id, 400).update)).status).toBe(201);
    // …but not once the grace period is over.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 6_000 });
    const later = await openCanvas(ada, canvases[0]);
    expect((await push(ada, canvases[0], drawShape(later, ada.id, 500).update)).status).toBe(403);
  });

  it("the clock advances on its own and the game ends after the last round", async () => {
    const { ada, bo, room, canvases } = await relay(1);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 61_000 });
    as(bo);
    const r1 = (
      (await (await item.GET(req(`/api/rooms/${room.id}`), ctx(room.id))).json()) as {
        room: RoomJson;
      }
    ).room;
    expect(r1.round).toBe(1);
    vi.setSystemTime(Date.now() + 5 * 60_000);
    const over = (
      (await (await item.GET(req(`/api/rooms/${room.id}`), ctx(room.id))).json()) as {
        room: RoomJson;
      }
    ).room;
    expect(over.status).toBe("ended");
    vi.useRealTimers();
    // Canvases go back to their starters; the others keep view access.
    const p = await Project.findById(canvases[0]).lean();
    expect(p!.ownerId.toString()).toBe(ada.id);
    expect(p!.collaborators.map((c) => c.role)).toEqual(["viewer", "viewer"]);
    const b = await openCanvas(bo, canvases[0]);
    expect((await push(bo, canvases[0], drawShape(b, bo.id).update)).status).toBe(403);
    const a = await openCanvas(ada, canvases[0]);
    expect((await push(ada, canvases[0], drawShape(a, ada.id).update)).status).toBe(201);
  });

  it("Rounds 2 with three people: six turns, everyone back on their own canvas in round 2", async () => {
    const ada = await user("Ada");
    const bo = await user("Bo");
    const cy = await user("Cy");
    const room = await createRoom(ada, { mode: "relay", rounds: 2 });
    await joinRoom(bo, room.code);
    await joinRoom(cy, room.code);
    const live = await started(ada, room.id);
    const canvases = live.participants.map((p) => p.canvasId!);
    expect(live.totalRounds).toBe(6);
    // Through round 1 (turns 0–2) to the start of round 2 (turn 3).
    for (let turn = 1; turn <= 3; turn++) {
      const r = ((await (await act(ada, room.id, { action: "next" })).json()) as { room: RoomJson })
        .room;
      expect(r.round).toBe(turn);
      expect(r.status).toBe("live");
    }
    // Round 2 starts like round 1: Ada on her own canvas, not on Bo's.
    const own = await openCanvas(ada, canvases[0]);
    expect((await push(ada, canvases[0], drawShape(own, ada.id, 600).update)).status).toBe(201);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 6_000 }); // past the swap's grace
    const bos = await openCanvas(ada, canvases[1]);
    expect((await push(ada, canvases[1], drawShape(bos, ada.id, 700).update)).status).toBe(403);
    vi.useRealTimers();
    // Two more turns, then the last one ends the game.
    for (let turn = 4; turn <= 5; turn++)
      expect(
        ((await (await act(ada, room.id, { action: "next" })).json()) as { room: RoomJson }).room
          .round,
      ).toBe(turn);
    const end = ((await (await act(ada, room.id, { action: "next" })).json()) as { room: RoomJson })
      .room;
    expect(end.status).toBe("ended");
  });

  it("pausing stops all drawing; resuming keeps the time that was left", async () => {
    const { ada, room, canvases } = await relay();
    const paused = (
      (await (await act(ada, room.id, { action: "pause" })).json()) as {
        room: RoomJson & { pausedRemainingMs: number };
      }
    ).room;
    expect(paused.status).toBe("paused");
    expect(paused.pausedRemainingMs).toBeGreaterThan(4 * 60_000);
    const a = await openCanvas(ada, canvases[0]);
    expect((await push(ada, canvases[0], drawShape(a, ada.id).update)).status).toBe(403);
    const resumed = (
      (await (await act(ada, room.id, { action: "resume" })).json()) as {
        room: RoomJson & { roundEndsAt: string };
      }
    ).room;
    expect(resumed.status).toBe("live");
    expect(new Date(resumed.roundEndsAt).getTime() - Date.now()).toBeGreaterThan(4 * 60_000);
  });

  it("relays a stroke in progress only from whoever's turn it is", async () => {
    const { ada, bo, room, canvases } = await relay();
    const slice = (projectId: string) => ({
      projectId,
      strokeId: "s1",
      seq: 0,
      pts: [1, 2, 0.5, 3, 4, 0.6],
      style: { color: 0x112233, size: 12, opacity: 1, erase: false },
      done: false,
    });
    // A listener in the room (as another instance's stream would be) hears it over Redis.
    const heard: BusEvent[] = [];
    const sub = roomBus().subscribe(room.id, (e) => heard.push(e));
    expect(await sub.ready).toBe(true);
    as(ada);
    const ok = await live.POST(
      req(`/api/rooms/${room.id}/live`, { method: "POST", json: slice(canvases[0]) }),
      ctx(room.id),
    );
    expect(ok.status).toBe(204);
    as(bo);
    const no = await live.POST(
      req(`/api/rooms/${room.id}/live`, { method: "POST", json: slice(canvases[0]) }),
      ctx(room.id),
    );
    expect(no.status).toBe(403);
    await vi.waitFor(() => expect(heard.filter((e) => e.type === "live")).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 100));
    const got = heard.filter((e) => e.type === "live");
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ userId: ada.id, projectId: canvases[0], strokeId: "s1" });
    sub.close();
    // Nothing of it is written to MongoDB.
    expect(await RoomLive.countDocuments({})).toBe(0);
  });

  it("while Redis is away, live strokes are refused (not queued) and come back with it", async () => {
    if (!db.redis) return; // TEST_REDIS=memory: there is no Redis to stop
    const { ada, room, canvases } = await relay();
    const slice = {
      projectId: canvases[0],
      strokeId: "s2",
      seq: 0,
      pts: [1, 2, 0.5],
      style: { color: 0x112233, size: 12, opacity: 1, erase: false },
      done: false,
    };
    const post = () => {
      as(ada);
      return live.POST(
        req(`/api/rooms/${room.id}/live`, { method: "POST", json: slice }),
        ctx(room.id),
      );
    };
    expect((await post()).status).toBe(204);
    await db.redis.stop();
    await vi.waitFor(() => expect(roomBus().healthy).toBe(false));
    const down = await post();
    expect(down.status).toBe(503);
    expect(((await down.json()) as { error: { code: string } }).error.code).toBe(
      "REALTIME_UNAVAILABLE",
    );
    // Durable work still goes on: the room itself answers.
    as(ada);
    expect((await item.GET(req(`/api/rooms/${room.id}`), ctx(room.id))).status).toBe(200);
    await db.redis.start();
    await vi.waitFor(() => expect(roomBus().healthy).toBe(true), { timeout: 15_000 });
    expect((await post()).status).toBe(204);
  }, 30_000);
});

describe("realtime service passes (tickets and draw grants)", () => {
  const SECRET = "s".repeat(16) + "e".repeat(16) + "c".repeat(8);
  const on = () => {
    vi.stubEnv("REALTIME_URL", "wss://rt.example.test");
    vi.stubEnv("REALTIME_TICKET_SECRET", SECRET);
  };
  afterEach(() => {
    vi.unstubAllEnvs();
    clearLiveRooms();
  });
  async function ticket(u: U, roomId: string) {
    as(u);
    return realtimeTicket.POST(
      req(`/api/rooms/${roomId}/realtime`, { method: "POST" }),
      ctx(roomId),
    );
  }
  async function grant(u: U, roomId: string, projectId: string) {
    as(u);
    return liveGrant.POST(
      req(`/api/rooms/${roomId}/live-grant`, { method: "POST", json: { projectId } }),
      ctx(roomId),
    );
  }

  it("is off until both settings are there, and never weakens to plain ws://", async () => {
    const ada = await user("Ada");
    const room = await createRoom(ada, { mode: "shared" });
    const off = async (res: Response) => {
      expect(res.status).toBe(404);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe("REALTIME_OFF");
    };
    await off(await ticket(ada, room.id));
    vi.stubEnv("REALTIME_URL", "ws://rt.example.test");
    vi.stubEnv("REALTIME_TICKET_SECRET", SECRET);
    await off(await ticket(ada, room.id));
    vi.stubEnv("REALTIME_URL", "wss://rt.example.test");
    vi.stubEnv("REALTIME_TICKET_SECRET", "short");
    await off(await ticket(ada, room.id));
  });

  it("gives members a ticket the service accepts, and nobody else", async () => {
    on();
    const ada = await user("Ada");
    const eve = await user("Eve");
    const room = await createRoom(ada, { mode: "shared" });
    const res = await ticket(ada, room.id);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toContain("no-store");
    const body = (await res.json()) as { url: string; ticket: string };
    expect(body.url).toBe(`wss://rt.example.test/rooms/${room.id}`);
    const check = rtTicket.verifyTicket(SECRET, body.ticket);
    expect(check.ok && check.ticket).toMatchObject({ room: room.id, user: ada.id });
    // A ticket is not a grant.
    expect(rtTicket.verifyGrant(SECRET, body.ticket).ok).toBe(false);
    const outsider = await ticket(eve, room.id); // the room stays hidden, as everywhere
    expect(outsider.status).toBe(404);
    expect(((await outsider.json()) as { error: { code: string } }).error.code).not.toBe(
      "REALTIME_OFF",
    );
    currentUser.value = null;
    const anon = await realtimeTicket.POST(
      req(`/api/rooms/${room.id}/realtime`, { method: "POST" }),
      ctx(room.id),
    );
    expect(anon.status).toBe(401);
  });

  it("grants follow the same rules as POST /live, with a short life for relay turns", async () => {
    on();
    const ada = await user("Ada");
    const bo = await user("Bo");
    const eve = await user("Eve");
    const shared = await createRoom(ada, { mode: "shared" });
    await joinRoom(bo, shared.code);
    // Not started yet: no drawing, so no grant.
    expect((await grant(ada, shared.id, "a".repeat(24))).status).toBe(409);
    const started1 = await started(ada, shared.id);
    const canvas = started1.participants[0].canvasId!;
    const res = await grant(bo, shared.id, canvas);
    expect(res.status).toBe(200);
    const { grant: g, ttlMs } = (await res.json()) as { grant: string; ttlMs: number };
    expect(ttlMs).toBe(20_000);
    const check = rtTicket.verifyGrant(SECRET, g);
    expect(check.ok && check.grant).toMatchObject({ room: shared.id, user: bo.id, canvas });
    // Who the service may send Bo's strokes in progress to: everyone in the room.
    expect(check.ok && [...check.grant.audience!].sort()).toEqual([ada.id, bo.id].sort());
    expect(rtTicket.verifyTicket(SECRET, g).ok).toBe(false); // a grant is not a ticket
    expect((await grant(eve, shared.id, canvas)).status).toBe(404); // the room stays hidden
    expect((await grant(bo, shared.id, "b".repeat(24))).status).toBe(404); // not this room's
    const bad = await liveGrant.POST(
      req(`/api/rooms/${shared.id}/live-grant`, { method: "POST", json: { projectId: "x" } }),
      ctx(shared.id),
    );
    expect(bad.status).toBe(400);

    // Relay: only the canvas in front of you, and only for a few seconds at a time.
    const cy = await user("Cy");
    const relay = await createRoom(cy, { mode: "relay" });
    await joinRoom(ada, relay.code);
    const r = await started(cy, relay.id);
    const mine = r.participants.find((p) => p.userId === cy.id)!.canvasId!;
    const theirs = r.participants.find((p) => p.userId === ada.id)!.canvasId!;
    const ok = await grant(cy, relay.id, mine);
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as { ttlMs: number }).ttlMs).toBeLessThanOrEqual(3_000);
    expect((await grant(cy, relay.id, theirs)).status).toBe(403);
  });
});

describe("live slices: short permission cache, cancel", () => {
  beforeEach(() => clearLiveRooms());
  afterEach(() => vi.restoreAllMocks());

  const slice = (projectId: string, extra: Record<string, unknown> = {}) => ({
    projectId,
    strokeId: "c1",
    seq: 0,
    pts: [1, 2, 0.5],
    style: { color: 0x112233, size: 12, opacity: 1, erase: false },
    done: false,
    ...extra,
  });
  async function post(u: U, roomId: string, body: Record<string, unknown>) {
    as(u);
    return live.POST(req(`/api/rooms/${roomId}/live`, { method: "POST", json: body }), ctx(roomId));
  }
  async function sharedRoom() {
    const ada = await user("Ada");
    const bo = await user("Bo");
    const room = await createRoom(ada, { mode: "shared" });
    expect((await joinRoom(bo, room.code)).status).toBe(200);
    const live = await started(ada, room.id);
    const canvas = live.participants.find((p) => p.canvasId)!.canvasId!;
    return { ada, bo, room, canvas };
  }

  it("rejects stale preview epochs and legacy grants after a real checkpoint, while relaying new HTTP previews", async () => {
    const { ada, room, canvas } = await sharedRoom();
    vi.stubEnv("CANVAS_CHECKPOINT_ENABLED", "true");
    const { checkpointRoomCanvas } = await import("@/lib/sync/canvas-store");
    const { Types } = await import("mongoose");
    const args = {
      projectId: new Types.ObjectId(canvas),
      ownerId: new Types.ObjectId(ada.id),
      epoch: 0,
    };
    try {
      const preview = await checkpointRoomCanvas(args);
      await checkpointRoomCanvas({
        ...args,
        revision: preview.revision,
        requestId: crypto.randomUUID(),
      });
      expect((await post(ada, room.id, slice(canvas))).status).toBe(409);
      const { liveGrantFor } = await import("@/lib/rooms/live");
      await expect(liveGrantFor(ada.id, room.id, canvas)).rejects.toMatchObject({
        code: "CANVAS_EPOCH_CHANGED",
      });
      const received: BusEvent[] = [];
      const sub = roomBus().subscribe(room.id, (event) => received.push(event));
      await sub.ready;
      try {
        expect((await post(ada, room.id, slice(canvas, { epoch: 1 }))).status).toBe(204);
        await vi.waitFor(() =>
          expect(received.some((event) => event.type === "live" && event.epoch === 1)).toBe(true),
        );
      } finally {
        sub.close();
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("a started shared room is read once per person, not for every slice", async () => {
    const { ada, bo, room, canvas } = await sharedRoom();
    const reads = vi.spyOn(Room, "findById");
    for (let i = 0; i < 5; i++)
      expect((await post(ada, room.id, slice(canvas, { seq: i }))).status).toBe(204);
    expect(reads).toHaveBeenCalledTimes(1);
    // Never shared between people: Bo's first slice reads the room for Bo.
    expect((await post(bo, room.id, slice(canvas))).status).toBe(204);
    expect(reads).toHaveBeenCalledTimes(2);
    expect(LIVE_ROOM_CACHE_MS).toBeLessThanOrEqual(2_000);
  });

  it("a room change seen by this instance's change stream clears the room's entries", async () => {
    // Membership can't change once a room has started (no leave/remove), so a cached copy of
    // a started shared room can't allow anything a fresh read would refuse; clearing on change
    // keeps even that copy no older than the room's last change.
    const { ada, bo, room, canvas } = await sharedRoom();
    const sub = roomHub.subscribe(room.id, () => {}); // as an open stream on this instance
    expect(await sub.ready).toBe(true);
    try {
      expect((await post(ada, room.id, slice(canvas))).status).toBe(204);
      expect((await post(bo, room.id, slice(canvas))).status).toBe(204);
      expect(cachedLiveRoom(ada.id, room.id)).not.toBeNull();
      expect((await act(ada, room.id, { action: "end" })).status).toBe(200);
      await vi.waitFor(
        () => {
          expect(cachedLiveRoom(ada.id, room.id)).toBeNull();
          expect(cachedLiveRoom(bo.id, room.id)).toBeNull();
        },
        { timeout: 5_000 },
      );
      expect((await post(bo, room.id, slice(canvas))).status).toBe(204); // shared: still allowed
    } finally {
      sub.close();
    }
  });

  it("a refusal never comes from the cache: the room is read again", async () => {
    const ada = await user("Ada");
    const bo = await user("Bo");
    const room = await createRoom(ada, { mode: "side-by-side" });
    expect((await joinRoom(bo, room.code)).status).toBe(200);
    const r = await started(ada, room.id);
    const mine = r.participants.find((p) => p.userId === ada.id)!.canvasId!;
    const theirs = r.participants.find((p) => p.userId === bo.id)!.canvasId!;
    expect((await post(ada, room.id, slice(mine))).status).toBe(204);
    const reads = vi.spyOn(Room, "findById");
    expect((await post(ada, room.id, slice(theirs))).status).toBe(403);
    expect(reads).toHaveBeenCalledTimes(1); // checked against a fresh read, not the copy
    expect((await post(ada, room.id, slice("0".repeat(24)))).status).toBe(404);
  });

  it("relay turns are never cached: every slice reads the room, and a new turn applies at once", async () => {
    const ada = await user("Ada");
    const bo = await user("Bo");
    const room = await createRoom(ada, { mode: "relay", roundSeconds: 300 });
    expect((await joinRoom(bo, room.code)).status).toBe(200);
    const r = await started(ada, room.id);
    const first = r.participants.find((p) => p.userId === ada.id)!.canvasId!;
    const reads = vi.spyOn(Room, "findById");
    for (let i = 0; i < 3; i++)
      expect((await post(ada, room.id, slice(first, { seq: i }))).status).toBe(204);
    expect(reads).toHaveBeenCalledTimes(3);
    expect(cachedLiveRoom(ada.id, room.id)).toBeNull();
    expect((await post(bo, room.id, slice(first))).status).toBe(403);
    expect((await act(ada, room.id, { action: "next" })).status).toBe(200);
    // Bo's turn on Ada's first canvas starts now, not after a cache expires.
    expect((await post(bo, room.id, slice(first))).status).toBe(204);
  });

  it("a lobby is never cached: slices go through as soon as the room starts", async () => {
    const ada = await user("Ada");
    const room = await createRoom(ada, { mode: "shared" });
    const canvas = room.participants[0].canvasId;
    if (canvas) expect((await post(ada, room.id, slice(canvas))).status).toBe(409);
    expect(cachedLiveRoom(ada.id, room.id)).toBeNull();
    const r = await started(ada, room.id);
    expect((await post(ada, room.id, slice(r.participants[0].canvasId!))).status).toBe(204);
  });

  it("carries a discarded stroke's cancel to the others, and only when set", async () => {
    const { ada, room, canvas } = await sharedRoom();
    const heard: BusEvent[] = [];
    const sub = roomBus().subscribe(room.id, (e) => heard.push(e));
    expect(await sub.ready).toBe(true);
    try {
      expect((await post(ada, room.id, slice(canvas, { strokeId: "k1" }))).status).toBe(204);
      expect(
        (
          await post(
            ada,
            room.id,
            slice(canvas, { strokeId: "k1", seq: 1, done: true, cancel: true }),
          )
        ).status,
      ).toBe(204);
      expect((await post(ada, room.id, slice(canvas, { cancel: false }))).status).toBe(400);
      await vi.waitFor(() => expect(heard.filter((e) => e.type === "live")).toHaveLength(2));
      const [a, b] = heard.filter((e) => e.type === "live");
      expect(a).not.toHaveProperty("cancel");
      expect(b).toMatchObject({ strokeId: "k1", done: true, cancel: true });
    } finally {
      sub.close();
    }
  });

  it("forgetting a room drops every person's entry for it, and only for it", async () => {
    const { ada, bo, room, canvas } = await sharedRoom();
    await post(ada, room.id, slice(canvas));
    await post(bo, room.id, slice(canvas));
    expect(cachedLiveRoom(ada.id, room.id)).not.toBeNull();
    forgetLiveRoom("f".repeat(24));
    expect(cachedLiveRoom(ada.id, room.id)).not.toBeNull();
    forgetLiveRoom(room.id);
    expect(cachedLiveRoom(ada.id, room.id)).toBeNull();
    expect(cachedLiveRoom(bo.id, room.id)).toBeNull();
  });
});

describe("change-stream hub", () => {
  it("delivers a room's canvas updates and room changes to its listeners only", async () => {
    const ada = await user("Ada");
    const bo = await user("Bo");
    const room = await createRoom(ada, { mode: "shared" });
    await joinRoom(bo, room.code);
    const canvasId = (await started(ada, room.id)).participants[0].canvasId!;

    const got: { type: string; projectId?: string }[] = [];
    const other: unknown[] = [];
    // The first subscriber waits only for the change stream to open (not the 5 s fallback:
    // the driver's first reply, "resumeTokenChanged", says it's open).
    const t0 = performance.now();
    const sub = roomHub.subscribe(room.id, (e) => got.push(e));
    const sub2 = roomHub.subscribe("000000000000000000000000", (e) => other.push(e));
    expect(await sub.ready).toBe(true);
    expect(performance.now() - t0).toBeLessThan(2_000);

    const a = await openCanvas(ada, canvasId);
    await push(ada, canvasId, drawShape(a, ada.id).update);
    await act(ada, room.id, { action: "end" });
    await vi.waitFor(
      () => {
        expect(got.some((e) => e.type === "update" && e.projectId === canvasId)).toBe(true);
        expect(got.some((e) => e.type === "room")).toBe(true);
      },
      { timeout: 10_000 },
    );
    expect(other).toEqual([]);
    sub.close();
    sub2.close();
    // The server's own first state (compacted) is never broadcast.
    expect(await CanvasUpdate.countDocuments({ projectId: canvasId, compacted: true })).toBe(1);
  });
});

describe("joining after the start", () => {
  it("asks the host, who admits or declines; only the host decides", async () => {
    const ada = await user("Ada");
    const bo = await user("Bo");
    const room = await createRoom(ada, {
      mode: "side-by-side",
      canvasWidth: 640,
      canvasHeight: 480,
    });
    await joinRoom(bo, room.code);
    await started(ada, room.id);

    const cy = await user("Cy");
    const asked = await joinRoom(cy, room.code);
    expect(asked.status).toBe(202);
    expect(await asked.json()).toEqual({ pending: true, code: room.code });
    // Asking twice is one request; the room shows it to the people inside.
    expect((await joinRoom(cy, room.code)).status).toBe(202);
    as(ada);
    let dto = (
      (await (await act(ada, room.id, { action: "tick" })).json()) as {
        room: RoomJson & { requests: { userId: string; name: string }[] };
      }
    ).room;
    expect(dto.requests.map((q) => q.userId)).toEqual([cy.id]);
    // Someone waiting can't open anything yet.
    as(cy);
    expect((await item.GET(req(`/api/rooms/${room.id}`), ctx(room.id))).status).toBe(404);

    // A guest can't let people in.
    expect((await act(bo, room.id, { action: "admit", userId: cy.id })).status).toBe(403);

    // Declined: no longer listed; asking again asks again.
    expect((await act(ada, room.id, { action: "decline", userId: cy.id })).status).toBe(200);
    const declined = await Room.findById(room.id).lean();
    expect(declined!.requests?.[0]?.status).toBe("declined");
    expect((await joinRoom(cy, room.code)).status).toBe(202);

    // Admitted into a side-by-side room: a canvas of their own; everyone can watch everyone.
    const res = await act(ada, room.id, { action: "admit", userId: cy.id });
    expect(res.status).toBe(200);
    dto = ((await res.json()) as { room: typeof dto }).room;
    expect(dto.requests).toEqual([]);
    const mine = dto.participants.find((p) => p.userId === cy.id)!;
    expect(mine.canvasId).toBeTruthy();
    const own = await openCanvas(cy, mine.canvasId!);
    expect(own.meta).toMatchObject({ width: 640, height: 480 });
    expect((await push(cy, mine.canvasId!, drawShape(own, cy.id).update)).status).toBe(201);
    const bosCanvas = dto.participants.find((p) => p.userId === bo.id)!.canvasId!;
    await openCanvas(cy, bosCanvas); // can watch Bo
    await openCanvas(ada, mine.canvasId!); // Ada can watch Cy
    // but can't draw on someone else's canvas
    const theirs = await openCanvas(cy, bosCanvas);
    expect((await push(cy, bosCanvas, drawShape(theirs, cy.id).update)).status).toBe(403);
  });
});

describe("passcode", () => {
  type Dto = RoomJson & {
    locked: boolean;
    passcode: string | null;
    requests: { userId: string; quiet: boolean }[];
  };
  async function joinWith(u: U, code: string, extra: Record<string, unknown>) {
    as(u);
    return join.POST(
      req("/api/rooms/join", { method: "POST", json: { code, ...extra } }),
      noParams,
    );
  }
  const roomOf = async (res: Response) => ((await res.json()) as { room: Dto }).room;

  it("only the host sets it and sees it; the right passcode lets people straight in", async () => {
    const ada = await user("Ada");
    const bo = await user("Bo");
    const room = await createRoom(ada, { mode: "shared", canvasWidth: 640, canvasHeight: 480 });
    // A guest can't set it; malformed ones are refused.
    await joinRoom(bo, room.code);
    expect((await act(bo, room.id, { action: "passcode", passcode: "1234" })).status).toBe(403);
    expect((await act(ada, room.id, { action: "passcode", passcode: "12a4" })).status).toBe(400);
    const on = await roomOf(await act(ada, room.id, { action: "passcode", passcode: "4821" }));
    expect(on).toMatchObject({ locked: true, passcode: "4821" });
    // Bo (inside) sees that it's locked, never the digits.
    as(bo);
    const bos = await roomOf(await item.GET(req(`/api/rooms/${room.id}`), ctx(room.id)));
    expect(bos).toMatchObject({ locked: true, passcode: null });

    // The code alone isn't enough: asked for the passcode, nothing changes.
    const cy = await user("Cy");
    const bare = await joinRoom(cy, room.code);
    expect(bare.status).toBe(200);
    expect(await bare.json()).toEqual({ passcode: true, code: room.code });
    expect((await Room.findById(room.id).lean())!.participants).toHaveLength(2);
    // The right passcode: in.
    const res = await joinWith(cy, room.code, { passcode: "4821" });
    expect(res.status).toBe(200);
    const inside = await roomOf(res);
    expect(inside.participants.map((p) => p.userId)).toContain(cy.id);
    expect(inside.passcode).toBeNull();

    // After the start too, straight onto the shared canvas.
    const live = await started(ada, room.id);
    const dee = await user("Dee");
    const late = await roomOf(await joinWith(dee, room.code, { passcode: "4821" }));
    const shared = live.participants[0].canvasId;
    expect(late.participants.find((p) => p.userId === dee.id)?.canvasId).toBe(shared);
    const canvas = await openCanvas(dee, shared!);
    expect((await push(dee, shared!, drawShape(canvas, dee.id).update)).status).toBe(201);
  });

  it("five wrong passcodes and you can only ask; the host admits without a pop-up", async () => {
    const ada = await user("Ada");
    const room = await createRoom(ada, {
      mode: "side-by-side",
      canvasWidth: 640,
      canvasHeight: 480,
    });
    await act(ada, room.id, { action: "passcode", passcode: "4821" });
    const cy = await user("Cy");
    for (let left = 4; left >= 0; left--) {
      const res = await joinWith(cy, room.code, { passcode: "0000" });
      expect(res.status).toBe(403);
      const body = (await res.json()) as { error: { message: string } };
      expect(JSON.stringify(body)).toContain(
        left > 0 ? `${left} ${left === 1 ? "try" : "tries"} left` : "Ask the host",
      );
    }
    // Even the right one is refused now.
    expect((await joinWith(cy, room.code, { passcode: "4821" })).status).toBe(403);

    // Asking: a quiet request (listed, no pop-up), in the waiting room too.
    const asked = await joinWith(cy, room.code, { ask: true });
    expect(asked.status).toBe(202);
    let dto = await roomOf(await act(ada, room.id, { action: "tick" }));
    expect(dto.requests).toEqual([expect.objectContaining({ userId: cy.id, quiet: true })]);
    // The host admits them into the waiting room.
    dto = await roomOf(await act(ada, room.id, { action: "admit", userId: cy.id }));
    expect(dto.requests).toEqual([]);
    expect(dto.participants.map((p) => p.userId)).toEqual([ada.id, cy.id]);

    // Turned off: the code alone works again, and everyone's tries start over.
    const off = await roomOf(await act(ada, room.id, { action: "passcode", passcode: null }));
    expect(off).toMatchObject({ locked: false, passcode: null });
    const dee = await user("Dee");
    expect((await joinRoom(dee, room.code)).status).toBe(200);
    expect((await Room.findById(room.id).lean())!.passcodeTries).toEqual([]);

    // After the start without a passcode: asking is the usual request, with a pop-up.
    await started(ada, room.id);
    const eve = await user("Eve");
    expect((await joinRoom(eve, room.code)).status).toBe(202);
    dto = await roomOf(await act(ada, room.id, { action: "tick" }));
    expect(dto.requests).toEqual([expect.objectContaining({ userId: eve.id, quiet: false })]);
  });
});
