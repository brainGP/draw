import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { Types } from "mongoose";
import type { CurrentUser } from "@/lib/auth/session";
import { Room } from "@/models/Room";
import { makeUser, PNG_BYTES, startReplSet } from "./helpers/replset";

/**
 * Party games (Draw Battle, Impostor, Telephone) through the real route handlers against an
 * isolated replica set: phases, turn rules on canvas writes, hidden canvases, per-person
 * secrets in the room responses, votes and the end. Only the session is faked.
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
const thumb = await import("@/app/api/projects/[id]/thumbnail/route");
const sync = await import("@/app/api/projects/[id]/sync/route");
const updates = await import("@/app/api/projects/[id]/updates/route");
const engine = await import("@drawtogether/engine");
const service = await import("@/lib/rooms/service");
const { liveAudience } = await import("@/lib/rooms/live");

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
  db = await startReplSet("drawtogether_games_test");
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

type Game = {
  phase: string;
  step: number;
  totalSteps: number;
  done: string[];
  word: string | null;
  category: string | null;
  role: string | null;
  turnUserId: string | null;
  task: {
    kind: string;
    book: number;
    prompt: string | null;
    promptCanvasId: string | null;
    canvasId: string | null;
  } | null;
  books: { book: number; entries: { step: number; text: string | null }[] }[];
  results: {
    ranking: { userId: string; average: number; place: number }[];
    winner: string | null;
    caught: boolean;
    impostorId: string | null;
  } | null;
};
type GameRoom = RoomJson & { game: Game | null };

async function view(u: U, roomId: string): Promise<GameRoom> {
  as(u);
  const res = await item.GET(req(`/api/rooms/${roomId}`), ctx(roomId));
  expect(res.status).toBe(200);
  return ((await res.json()) as { room: GameRoom }).room;
}
async function move(u: U, roomId: string, json: Record<string, unknown>, status = 200) {
  const res = await act(u, roomId, json);
  if (res.status !== status) throw new Error(`${res.status}: ${await res.text()}`);
  return res.status === 200 ? ((await res.json()) as { room: GameRoom }).room : null;
}
/** Can `u` load canvas `id` (the browser's first /sync)? */
async function canOpen(u: U, id: string) {
  as(u);
  const res = await sync.POST(
    req(`/api/projects/${id}/sync`, { method: "POST", bytes: new Uint8Array() }),
    ctx(id),
  );
  return res.status === 200;
}
async function draws(u: U, id: string) {
  const store = await openCanvas(u, id);
  return (await push(u, id, drawShape(store, u.id).update)).status;
}
/** Moves the server's clock forward (the next read advances the game). */
function later(ms: number) {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + ms });
}

/** Each person's view, one after another (the faked session is shared). */
async function viewsOf(people: U[], roomId: string) {
  const out: GameRoom[] = [];
  for (const u of people) out.push(await view(u, roomId));
  return out;
}

async function gameWith(mode: string, names: string[]) {
  const people = await Promise.all(names.map((n) => user(n)));
  if (names.length > 11) {
    const { setBillingSnapshot } = await import("@/lib/billing/gate");
    for (const p of people)
      await setBillingSnapshot(new Types.ObjectId(p.id), {
        plan: "pro_monthly",
        proUntil: new Date(Date.now() + 86_400_000),
      });
  }
  const [host, ...rest] = people;
  const room = await createRoom(host, { mode });
  for (const p of rest) expect((await joinRoom(p, room.code)).status).toBe(200);
  await started(host, room.id);
  return { people, host, room };
}

describe("Draw Battle", () => {
  it("hidden drawing, early end on Done, star votes (not your own), podium", async () => {
    const { people, host, room } = await gameWith("battle", ["Ada", "Bo", "Cy"]);
    const [ada, bo, cy] = people;
    let r = await view(ada, room.id);
    expect(r.game!.phase).toBe("word");
    expect(r.game!.word).toBeTruthy();
    expect(r.settings.roundSeconds).toBe(180);
    const canvas = (u: U) => r.participants.find((p) => p.userId === u.id)!.canvasId!;

    // Nobody draws during the theme reveal; then each draws only on their own canvas.
    expect(await draws(ada, canvas(ada))).toBe(403);
    later(6_000);
    r = await view(ada, room.id);
    expect(r.game!.phase).toBe("draw");
    expect(await draws(ada, canvas(ada))).toBe(201);
    // The others' drawings stay hidden until the vote.
    expect(await canOpen(bo, canvas(ada))).toBe(false);

    // Joining is closed once a game has started.
    const late = await user("Dee");
    expect((await joinRoom(late, room.code)).status).toBe(409);

    for (const u of people) await move(u, room.id, { action: "done" });
    r = await view(bo, room.id);
    expect(r.game!.phase).toBe("vote");
    expect(await canOpen(bo, canvas(ada))).toBe(true);
    expect(await draws(ada, canvas(ada))).toBe(201); // a stroke finished on the bell
    later(6_000 + 6_000);
    expect(await draws(ada, canvas(ada))).toBe(403);

    // Everyone rates the same drawing at once, in turn: Ada's first.
    r = await view(bo, room.id);
    expect(r.game!.turnUserId).toBe(ada.id);
    expect(r.game!.totalSteps).toBe(3);
    await move(ada, room.id, { action: "vote", target: canvas(ada), stars: 5 }, 400);
    await move(ada, room.id, { action: "vote", target: canvas(bo), stars: 9 }, 400);
    // Not up yet.
    await move(ada, room.id, { action: "vote", target: canvas(bo), stars: 5 }, 409);
    await move(bo, room.id, { action: "vote", target: canvas(ada), stars: 4 });
    r = await view(ada, room.id);
    expect(r.game!.done).toEqual([bo.id]);
    expect(r.game!.step).toBe(0);
    await move(cy, room.id, { action: "vote", target: canvas(ada), stars: 4 });
    // All rated Ada's: on to Bo's.
    r = await view(ada, room.id);
    expect([r.game!.step, r.game!.turnUserId]).toEqual([1, bo.id]);
    await move(bo, room.id, { action: "vote", target: canvas(ada), stars: 1 }, 409);
    await move(ada, room.id, { action: "vote", target: canvas(bo), stars: 5 });
    await move(cy, room.id, { action: "vote", target: canvas(bo), stars: 3 });
    r = await view(ada, room.id);
    expect(r.game!.turnUserId).toBe(cy.id);
    await move(ada, room.id, { action: "vote", target: canvas(cy), stars: 2 });
    // Votes are private until the end.
    r = await view(cy, room.id);
    expect(r.game!.results).toBeNull();
    expect(JSON.stringify(r)).not.toContain('"stars":5');
    const last = await move(bo, room.id, { action: "vote", target: canvas(cy), stars: 3 });
    expect(last!.status).toBe("ended");
    expect(last!.game!.phase).toBe("results");
    expect(last!.game!.results!.ranking.map((x) => [x.userId, x.average, x.place])).toEqual([
      [ada.id, 4, 1],
      [bo.id, 4, 1],
      [cy.id, 2.5, 3],
    ]);

    // Only the host can play again, and only once it's over: same room, same people.
    await move(bo, room.id, { action: "again" }, 403);
    const again = await move(host, room.id, { action: "again" });
    expect(again!.status).toBe("lobby");
    expect(again!.game).toBeNull();
    expect(again!.code).toBe(room.code);
    expect(again!.participants.map((p) => p.userId).sort()).toEqual(people.map((u) => u.id).sort());
    expect(again!.participants.every((p) => p.canvasId === null)).toBe(true);
    await move(host, room.id, { action: "again" }, 409);
    await move(host, room.id, { action: "start" });
    r = await view(cy, room.id);
    expect([r.status, r.game!.phase]).toEqual(["live", "word"]);
  });
});

describe("your rooms list: each card shows what is drawn in that room", () => {
  /** `u`'s rooms as the list gives them: room id -> previews. */
  async function cards(u: U) {
    as(u);
    const res = await rooms.GET(req("/api/rooms"), noParams);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      rooms: { id: string; previews: { canvasId: string; url: string }[] }[];
    };
    return new Map(body.rooms.map((r) => [r.id, r.previews]));
  }
  async function draw(u: U, canvasId: string) {
    as(u);
    const res = await thumb.PUT(
      req(`/api/projects/${canvasId}/thumbnail`, {
        method: "PUT",
        bytes: PNG_BYTES,
        headers: { "content-type": "image/png" },
      }),
      ctx(canvasId),
    );
    expect(res.status).toBe(200);
  }

  it("a room shows its own drawing (not the same picture as every room of its kind)", async () => {
    const [ada, bo] = [await user("Ada"), await user("Bo")];
    const one = await createRoom(ada, { mode: "shared" });
    const two = await createRoom(ada, { mode: "shared" });
    for (const r of [one, two]) expect((await joinRoom(bo, r.code)).status).toBe(200);
    // Waiting rooms have no canvas yet: nothing to show.
    expect((await cards(bo)).get(one.id)).toEqual([]);
    const a = (await started(ada, one.id)).participants[0].canvasId!;
    const b = (await started(ada, two.id)).participants[0].canvasId!;
    expect((await cards(bo)).get(one.id)).toEqual([]); // started, nothing drawn yet
    await draw(ada, a);
    await draw(bo, b);
    const seen = await cards(bo);
    const p1 = seen.get(one.id)!;
    const p2 = seen.get(two.id)!;
    expect(p1.map((p) => p.canvasId)).toEqual([a]);
    expect(p2.map((p) => p.canvasId)).toEqual([b]);
    expect(p1[0].url.startsWith(`/api/projects/${a}/thumbnail?v=`)).toBe(true);
    expect(p1[0].url).not.toBe(p2[0].url);
  });

  it("Draw Battle: only your own drawing while everyone draws; all of them from the vote", async () => {
    const { people, host, room } = await gameWith("battle", ["Ada", "Bo", "Cy"]);
    const [ada, bo] = people;
    later(6_000);
    const r = await view(host, room.id);
    expect(r.game!.phase).toBe("draw");
    const canvas = (u: U) => r.participants.find((p) => p.userId === u.id)!.canvasId!;
    for (const u of people) await draw(u, canvas(u));
    expect((await cards(bo)).get(room.id)!.map((p) => p.canvasId)).toEqual([canvas(bo)]);
    expect((await cards(ada)).get(room.id)!.map((p) => p.canvasId)).toEqual([canvas(ada)]);
    for (const u of people) await move(u, room.id, { action: "done" });
    expect((await view(bo, room.id)).game!.phase).toBe("vote");
    expect(new Set((await cards(bo)).get(room.id)!.map((p) => p.canvasId))).toEqual(
      new Set(people.map(canvas)),
    );
  });
});

describe("strokes in progress: who the realtime service may send them to", () => {
  it("Draw Battle: only the drawer while drawing; everyone from the vote (as the room stream)", async () => {
    const { people, room } = await gameWith("battle", ["Ada", "Bo", "Cy"]);
    const [ada] = people;
    later(6_000);
    let r = await view(ada, room.id);
    expect(r.game!.phase).toBe("draw");
    const canvas = r.participants.find((p) => p.userId === ada.id)!.canvasId!;
    const lean = async () => (await Room.findById(room.id).lean()) as never;
    expect(liveAudience(await lean(), canvas)).toEqual([ada.id]);
    for (const u of people) await move(u, room.id, { action: "done" });
    r = await view(ada, room.id);
    expect(r.game!.phase).toBe("vote");
    expect(new Set(liveAudience(await lean(), canvas))).toEqual(new Set(people.map((p) => p.id)));
  });
});

describe("Impostor", () => {
  it("one secret impostor, turn-by-turn strokes, a vote and a last guess", async () => {
    const { people, host, room } = await gameWith("impostor", ["Ada", "Bo", "Cy"]);
    const views = await viewsOf(people, room.id);
    const impostors = views.filter((v) => v.game!.role === "impostor");
    expect(impostors).toHaveLength(1);
    const stored = (await Room.findById(room.id).lean())!.game!;
    for (const v of views) {
      if (v.game!.role === "impostor") {
        expect(v.game!.word).toBeNull();
        expect(JSON.stringify(v)).not.toContain(`"${stored.word}"`);
      } else expect(v.game!.word).toBe(stored.word);
      // Nobody is told who the impostor is.
      expect(JSON.stringify(v)).not.toContain('"impostorId":"');
    }
    const imp = people.find((u) => u.id === stored.impostorId)!;
    const shared = views[0].participants[0].canvasId!;

    later(8_000);
    let r = await view(host, room.id);
    expect(r.game!.phase).toBe("turns");
    const first = people.find((u) => u.id === r.game!.turnUserId)!;
    const other = people.find((u) => u !== first)!;
    expect(await draws(other, shared)).toBe(403);
    // A stroke in progress is relayed only from whoever's turn it is.
    const slice = {
      projectId: shared,
      strokeId: "s1",
      seq: 0,
      pts: [1, 2, 0.5, 3, 4, 0.6],
      style: { color: 0x112233, size: 12, opacity: 1, erase: false },
      done: false,
    };
    for (const [u, status] of [
      [other, 403],
      [first, 204],
    ] as const) {
      as(u);
      const res = await live.POST(
        req(`/api/rooms/${room.id}/live`, { method: "POST", json: slice }),
        ctx(room.id),
      );
      expect(res.status).toBe(status);
    }
    expect(await draws(first, shared)).toBe(201);
    r = (await move(first, room.id, { action: "done" }))!;
    expect(r.game!.step).toBe(1);
    expect(r.game!.turnUserId).not.toBe(first.id);
    // Only the person whose turn it is can end it.
    await move(first, room.id, { action: "done" }, 409);

    // The host skips through the remaining turns.
    while (r.game!.phase === "turns") r = (await move(host, room.id, { action: "next" }))!;
    expect(r.game!.phase).toBe("vote");
    await move(imp, room.id, { action: "vote", target: imp.id }, 400);
    for (const u of people) {
      const target = u === imp ? people.find((x) => x !== imp)! : imp;
      r = (await move(u, room.id, { action: "vote", target: target.id }))!;
    }
    expect(r.game!.phase).toBe("guess");
    expect(r.game!.results!.caught).toBe(true);
    await move(other === imp ? first : other, room.id, { action: "guess", text: "cat" }, 403);
    const end = (await move(imp, room.id, { action: "guess", text: stored.word!.toUpperCase() }))!;
    expect(end.status).toBe("ended");
    expect(end.game!.results).toMatchObject({
      winner: "impostor",
      caught: true,
      impostorId: imp.id,
    });
    // The shared drawing is view-only afterwards.
    expect(await draws(host, shared)).toBe(201); // the owner keeps their canvas
    const nonOwner = people.find((u) => u !== host)!;
    expect(await draws(nonOwner, shared)).toBe(403);
  });
});

type TieGame = Game & { runoff: string[]; tieBreak: string | null };

/** A 4-person impostor game, through the turns, to a 2–2 vote (Ada and Bo tied). */
async function tiedGame() {
  const { people, host, room } = await gameWith("impostor", ["Ada", "Bo", "Cy", "Di"]);
  later(8_000);
  let r = await view(host, room.id);
  while (r.game!.phase === "turns") r = (await move(host, room.id, { action: "next" }))!;
  expect(r.game!.phase).toBe("vote");
  const [a, b, c, d] = people;
  // Ada and Bo point at each other; Cy at Ada, Di at Bo: 2–2.
  await move(a, room.id, { action: "vote", target: b.id });
  const seen = await view(c, room.id);
  expect(seen.game!.done).toEqual([a.id]); // who has voted, not for whom
  await move(b, room.id, { action: "vote", target: a.id });
  await move(c, room.id, { action: "vote", target: a.id });
  r = (await move(d, room.id, { action: "vote", target: b.id }))!;
  const g = r.game as TieGame;
  expect(g.phase).toBe("tie");
  expect(g.runoff.sort()).toEqual([a.id, b.id].sort());
  expect(g.results).toBeNull();
  return { people, host, room };
}

describe("Impostor: a tied vote", () => {
  it("everyone chooses; most want a vote again, between the tied players only", async () => {
    const { people, room } = await tiedGame();
    const [a, b, c, d] = people;
    await move(c, room.id, { action: "vote", target: a.id }, 409); // not voting now
    await move(c, room.id, { action: "tie-break", choice: "draw" });
    await move(c, room.id, { action: "tie-break", choice: "vote" }); // changed their mind
    await move(a, room.id, { action: "tie-break", choice: "vote" });
    const mid = (await move(b, room.id, { action: "tie-break", choice: "draw" }))!;
    const seen = mid.game as TieGame & { tieVotes: { by: string; choice: string }[] };
    expect(seen.phase).toBe("tie");
    expect(seen.tieVotes).toHaveLength(3);
    const r = (await move(d, room.id, { action: "tie-break", choice: "vote" }))!;
    const g = r.game as TieGame;
    expect(g.phase).toBe("vote");
    expect(g.tieBreak).toBe("vote");
    expect(g.runoff.sort()).toEqual([a.id, b.id].sort());
    expect(g.done).toEqual([]);
    await move(c, room.id, { action: "vote", target: d.id }, 400);
    await move(c, room.id, { action: "vote", target: b.id });
  });

  it("or, if most want it, one more round of drawing, then a vote between everyone", async () => {
    const { people, host, room } = await tiedGame();
    const [a, b, c, d] = people;
    await move(a, room.id, { action: "tie-break", choice: "draw" });
    await move(b, room.id, { action: "tie-break", choice: "draw" });
    await move(c, room.id, { action: "tie-break", choice: "vote" });
    let r = (await move(d, room.id, { action: "tie-break", choice: "draw" }))!;
    let g = r.game as TieGame;
    expect(g.phase).toBe("turns");
    expect(g.tieBreak).toBe("draw");
    expect(g.totalSteps).toBe(8);
    const first = people.find((u) => u.id === g.turnUserId)!;
    const shared = r.participants[0].canvasId!;
    expect(await draws(first, shared)).toBe(201);
    while (r.game!.phase === "turns") r = (await move(host, room.id, { action: "next" }))!;
    g = r.game as TieGame;
    expect(g.phase).toBe("vote");
    expect(g.runoff).toEqual([]);
    await move(c, room.id, { action: "vote", target: d.id }); // anyone can be voted for
  });
});

describe("a full room moving at once", () => {
  const names = Array.from({ length: 16 }, (_, i) => `P${i}`);
  /** Everyone's move at the same instant, straight to the service (sessions aren't shared). */
  const together = (people: U[], roomId: string, move: (u: U, i: number) => unknown) =>
    Promise.allSettled(people.map((u, i) => service.roomAction(u, roomId, move(u, i))));
  const failures = (r: PromiseSettledResult<unknown>[]) =>
    r
      .filter((x) => x.status === "rejected")
      .map((x) => String((x as PromiseRejectedResult).reason));

  it("15 people joining with the code at the same moment all get in", async () => {
    const people = await Promise.all(names.map((n) => user(n)));
    const room = await createRoom(people[0], { mode: "telephone" });
    const res = await Promise.allSettled(
      people.slice(1).map((u) => service.joinRoom(u, room.code)),
    );
    expect(failures(res)).toEqual([]);
    expect((await Room.findById(room.id).lean())!.participants).toHaveLength(16);
  });

  it("telephone: 16 sentences sent together all land", async () => {
    const { people, room } = await gameWith("telephone", names);
    const r = await together(people, room.id, (u) => ({
      action: "submit",
      text: `${u.name} rides a bike`,
    }));
    expect(failures(r)).toEqual([]);
    const stored = (await Room.findById(room.id).lean())!.game!;
    // All in: the write step ended and every sentence is kept.
    expect(stored.entries.filter((e) => e.step === 0 && e.text)).toHaveLength(16);
  });

  it("battle: 15 ratings of the same drawing sent together all land", async () => {
    const { people, host, room } = await gameWith("battle", names);
    let r = await view(host, room.id);
    while (r.game!.phase !== "vote") r = (await move(host, room.id, { action: "next" }))!;
    const up = r.participants[0];
    const res = await together(people.slice(1), room.id, () => ({
      action: "vote",
      target: up.canvasId,
      stars: 4,
    }));
    expect(failures(res)).toEqual([]);
    const stored = (await Room.findById(room.id).lean())!.game!;
    expect(stored.votes.filter((v) => v.target === up.canvasId)).toHaveLength(15);
  });

  it("impostor: 16 accusations sent together all land", async () => {
    const { people, host, room } = await gameWith("impostor", names);
    later(8_000);
    let r = await view(host, room.id);
    while (r.game!.phase === "turns") r = (await move(host, room.id, { action: "next" }))!;
    expect(r.game!.phase).toBe("vote");
    // Everyone accuses P0 (P0 accuses P1): no tie, so the vote is decided in one go.
    const res = await together(people, room.id, (u, i) => ({
      action: "vote",
      target: i === 0 ? people[1].id : people[0].id,
    }));
    expect(failures(res)).toEqual([]);
    const stored = (await Room.findById(room.id).lean())!.game!;
    expect(stored.phase).not.toBe("vote");
  });
});

describe("Telephone", () => {
  it("passes sentences and drawings along, each seeing only the step before", async () => {
    const { people, host, room } = await gameWith("telephone", ["Ada", "Bo", "Cy"]);
    let r = await view(host, room.id);
    expect(r.game!.phase).toBe("write");
    expect(r.game!.totalSteps).toBe(3);
    expect(r.participants.every((p) => p.canvasId === null)).toBe(true);

    const sentence = (u: U) => `${u.name} rides a llama`;
    for (const u of people) await move(u, room.id, { action: "submit", text: sentence(u) });
    // Everyone wrote: a drawing step, with a fresh canvas for each book.
    const drawTasks = await viewsOf(people, room.id);
    expect(drawTasks[0].game!.phase).toBe("draw");
    const tasks = drawTasks.map((v) => v.game!.task!);
    expect(new Set(tasks.map((t) => t.canvasId)).size).toBe(3);
    for (let i = 0; i < 3; i++) {
      const t = tasks[i];
      expect(t.kind).toBe("draw");
      // You get exactly one other person's sentence, never anyone else's.
      expect(t.prompt).toBe(sentence(people[t.book]));
      expect(t.book).not.toBe(i);
      const others = people.filter((_, j) => j !== t.book).map(sentence);
      for (const s of others) expect(JSON.stringify(drawTasks[i])).not.toContain(s);
    }
    const [ada, bo, cy] = people;
    const adaCanvas = tasks[0].canvasId!;
    expect(await draws(ada, adaCanvas)).toBe(201);
    expect(await canOpen(bo, adaCanvas)).toBe(false); // not even visible to others yet
    for (const u of people) await move(u, room.id, { action: "done" });

    // The guess step: each describes the drawing made from the sentence before theirs.
    const guessViews = await viewsOf(people, room.id);
    expect(guessViews[0].game!.phase).toBe("guess");
    const seesAda = people.find((_, i) => guessViews[i].game!.task!.promptCanvasId === adaCanvas)!;
    expect(seesAda).toBeTruthy();
    expect(seesAda).not.toBe(ada);
    expect(await canOpen(seesAda, adaCanvas)).toBe(true);
    const third = people.find((u) => u !== ada && u !== seesAda)!;
    expect(await canOpen(third, adaCanvas)).toBe(false);
    // Drawing is over for that canvas, after the grace moment.
    later(6_000);
    expect(await draws(ada, adaCanvas)).toBe(403);

    for (const u of [ada, bo]) await move(u, room.id, { action: "submit", text: "a llama" });
    // Cy never answers: the clock ends the step and the chain keeps an empty entry.
    later(6_000 + 50_000);
    r = await view(cy, room.id);
    expect(r.game!.phase).toBe("reveal");
    expect(r.game!.books).toHaveLength(1);
    expect(r.game!.books[0].entries).toHaveLength(1);

    // Only the host reveals; 3 chains × 3 steps, then it's over.
    await move(bo, room.id, { action: "reveal-next" }, 403);
    for (let i = 0; i < 8; i++) r = (await move(host, room.id, { action: "reveal-next" }))!;
    expect(r.game!.phase).toBe("reveal");
    expect(r.game!.books).toHaveLength(3);
    r = (await move(host, room.id, { action: "reveal-next" }))!;
    expect(r.status).toBe("ended");
    expect(r.game!.books.every((b) => b.entries.length === 3)).toBe(true);
    expect(
      r.game!.books.flatMap((b) => b.entries).filter((e) => e.step === 2 && e.text === null),
    ).toHaveLength(1);
    // At the end everyone can look at every drawing.
    expect(await canOpen(third, adaCanvas)).toBe(true);
  });

  it("needs at least 3 people", async () => {
    const ada = await user("Ada");
    const bo = await user("Bo");
    const room = await createRoom(ada, { mode: "telephone" });
    expect((await joinRoom(bo, room.code)).status).toBe(200);
    const res = await act(ada, room.id, { action: "start" });
    expect(res.status).toBe(409);
    expect(await res.text()).toContain("at least 3");
  });
});
