import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as Engine from "@drawtogether/engine";
import { HOLD_MAX, HOLD_MS, RealtimeSocket } from "@/lib/realtime/socket";
import { RoomConnection, type LiveSlice } from "@/lib/rooms/connection";
import type { RoomDTO } from "@/lib/rooms/schemas";
import { LiveSender } from "@/lib/drawing/live-strokes";

/**
 * The browser side of the realtime service: tickets, draw grants, reconnects, and the
 * fallback to POST /live whenever the socket can't take a slice.
 */

const ROOM = "a".repeat(24);
const CANVAS = "b".repeat(24);

class FakeSocket {
  static all: FakeSocket[] = [];
  sent: Record<string, unknown>[] = [];
  closed = false;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(
    readonly url: string,
    readonly protocols: string[],
  ) {
    FakeSocket.all.push(this);
  }
  send(s: string) {
    this.sent.push(JSON.parse(s));
  }
  close() {
    this.closed = true;
  }
  /** The service talks. */
  say(m: object) {
    this.onmessage?.({ data: JSON.stringify(m) });
  }
  /** The connection drops. */
  drop() {
    this.onclose?.();
  }
}
const last = () => FakeSocket.all[FakeSocket.all.length - 1];

type Call = { path: string; body: unknown };
function server(opts: { off?: boolean; grant?: number | "refuse" } = {}) {
  const calls: Call[] = [];
  let n = 0;
  const fetchImpl = vi.fn(async (path: string, init?: RequestInit) => {
    calls.push({ path, body: JSON.parse(String(init?.body ?? "{}")) });
    if (opts.off) return Response.json({ error: { code: "REALTIME_OFF" } }, { status: 404 });
    if (path.endsWith("/realtime"))
      return Response.json({ url: `wss://rt.test/rooms/${ROOM}`, ticket: `tk${++n}` });
    if (path.endsWith("/live-grant")) {
      if (opts.grant === "refuse")
        return Response.json({ error: { code: "NOT_YOUR_TURN" } }, { status: 403 });
      return Response.json({ grant: `g${++n}`, ttlMs: opts.grant ?? 20_000 });
    }
    return new Response(null, { status: 204 });
  });
  return { calls, fetchImpl: fetchImpl as unknown as typeof fetch };
}
/** The brush's samples: n points 10 px apart. */
const samples = (n: number) =>
  ({
    n,
    x: Float64Array.from({ length: n }, (_, i) => i * 10),
    y: Float64Array.from({ length: n }, () => 0),
  }) as unknown as Engine.SampleBuffer;
const slice = (seq = 0) => ({ projectId: CANVAS, strokeId: "s", seq, pts: [], done: false });
const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
  await vi.advanceTimersByTimeAsync(0);
};

let clock = 0;
function socket(srv: ReturnType<typeof server>) {
  return new RealtimeSocket(ROOM, {
    fetchImpl: srv.fetchImpl,
    WebSocketImpl: FakeSocket as unknown as typeof WebSocket,
    now: () => clock,
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  FakeSocket.all = [];
  clock = 1_000_000;
});
afterEach(() => vi.useRealTimers());

describe("RealtimeSocket", () => {
  it("stays out of the way when the service is off: POST /live, and no more asking", async () => {
    const srv = server({ off: true });
    const rt = socket(srv);
    rt.warm(CANVAS);
    await flush();
    expect(rt.isOff).toBe(true);
    expect(rt.trySend(CANVAS, slice())).toBe(false);
    await flush();
    expect(srv.calls.filter((c) => c.path.endsWith("/realtime"))).toHaveLength(1);
    expect(FakeSocket.all).toHaveLength(0);
  });

  it("opens one socket however often it is started while the ticket is on its way", async () => {
    const srv = server();
    const rt = socket(srv);
    rt.start(); // the room
    rt.start(); // the room again (something changed)
    rt.warm(CANVAS); // the canvas
    rt.trySend(CANVAS, slice()); // a stroke
    await flush();
    expect(srv.calls.filter((c) => c.path.endsWith("/realtime"))).toHaveLength(1);
    expect(FakeSocket.all).toHaveLength(1);
    rt.dispose();
  });

  it("connects with its ticket, sends its grant, then takes slices", async () => {
    const srv = server();
    const rt = socket(srv);
    rt.warm(CANVAS);
    await flush();
    const ws = last();
    expect(ws.url).toBe(`wss://rt.test/rooms/${ROOM}`);
    // rx.1: others' strokes in progress may come over this socket.
    expect(ws.protocols).toEqual(["dt.v1", "t.tk1", "rx.1"]);
    expect(srv.calls.find((c) => c.path.endsWith("/live-grant"))?.body).toEqual({
      projectId: CANVAS,
    });
    // Not open yet: the slice goes by POST.
    expect(rt.trySend(CANVAS, slice(0))).toBe(false);
    ws.say({ t: "hello", machine: "m", owner: true });
    expect(ws.sent[0]).toMatchObject({ t: "grant" });
    expect(rt.trySend(CANVAS, slice(1))).toBe(true);
    expect(ws.sent[1]).toEqual({ t: "live", d: slice(1) });
    // A canvas it holds no grant for: POST, and a grant is fetched for next time.
    const other = "c".repeat(24);
    expect(rt.trySend(other, { ...slice(2), projectId: other })).toBe(false);
    await flush();
    expect(srv.calls.filter((c) => c.path.endsWith("/live-grant"))).toHaveLength(2);
  });

  it("drops a grant the service refuses, and waits before asking again after a 403", async () => {
    const srv = server();
    const rt = socket(srv);
    rt.warm(CANVAS);
    await flush();
    last().say({ t: "hello" });
    expect(rt.trySend(CANVAS, slice())).toBe(true);
    last().say({ t: "refused", reason: "grant", projectId: CANVAS, seq: 0 });
    expect(rt.trySend(CANVAS, slice(1))).toBe(false);

    const refusing = server({ grant: "refuse" });
    const rt2 = socket(refusing);
    rt2.warm(CANVAS);
    await flush();
    last().say({ t: "hello" });
    for (let i = 0; i < 5; i++) expect(rt2.trySend(CANVAS, slice(i))).toBe(false);
    await flush();
    const asks = () => refusing.calls.filter((c) => c.path.endsWith("/live-grant")).length;
    expect(asks()).toBe(1);
    clock += 2_500;
    rt2.trySend(CANVAS, slice(9));
    await flush();
    expect(asks()).toBe(2);
  });

  it("renews a short grant before it runs out, and never sends on an expired one", async () => {
    const srv = server({ grant: 3_000 });
    const rt = socket(srv);
    rt.warm(CANVAS);
    await flush();
    last().say({ t: "hello" });
    const asks = () => srv.calls.filter((c) => c.path.endsWith("/live-grant")).length;
    expect(rt.trySend(CANVAS, slice())).toBe(true);
    expect(asks()).toBe(1);
    clock += 1_600; // under a second left
    expect(rt.trySend(CANVAS, slice(1))).toBe(true);
    await flush();
    expect(asks()).toBe(2);
    clock += 10_000; // long past: the grant counts as gone
    expect(rt.trySend(CANVAS, slice(2))).toBe(false);
  });

  it("reconnects with backoff and a new ticket, and sends its grants again", async () => {
    const srv = server();
    const rt = socket(srv);
    rt.warm(CANVAS);
    await flush();
    last().say({ t: "hello" });
    last().drop();
    expect(rt.trySend(CANVAS, slice())).toBe(false); // POST while it's away
    await vi.advanceTimersByTimeAsync(1_000);
    await flush();
    expect(FakeSocket.all).toHaveLength(2);
    expect(last().protocols[1]).toBe("t.tk3"); // a fresh ticket (tickets are spent once)
    last().say({ t: "hello" });
    expect(last().sent[0]).toMatchObject({ t: "grant" });
    expect(rt.trySend(CANVAS, slice(1))).toBe(true);
    // The service restarting asks for a reconnect.
    last().say({ t: "reconnect", inMs: 50 });
    expect(rt.trySend(CANVAS, slice(2))).toBe(false);
    await vi.advanceTimersByTimeAsync(60);
    await flush();
    expect(FakeSocket.all).toHaveLength(3);
    rt.dispose();
    expect(last().closed).toBe(true);
  });

  it("lets go when idle (so the service's machines can stop), and comes back on the next stroke", async () => {
    const srv = server();
    const rt = socket(srv);
    const pass = async (ms: number) => {
      clock += ms;
      await vi.advanceTimersByTimeAsync(ms);
    };
    rt.warm(CANVAS);
    await flush();
    last().say({ t: "hello" });
    await pass(4 * 60_000);
    rt.trySend(CANVAS, slice()); // drawing (its grant had run out: renewed)
    await flush();
    expect(rt.trySend(CANVAS, slice())).toBe(true); // the idle clock starts again
    await pass(4 * 60_000);
    expect(last().closed).toBe(false);
    await pass(61_000); // five minutes since the last stroke
    expect(last().closed).toBe(true);
    expect(rt.stats.idleCloses).toBe(1);
    await pass(5 * 60_000);
    expect(FakeSocket.all).toHaveLength(1); // no reconnecting for nobody

    // The next stroke goes by POST while a new socket (new ticket) opens.
    expect(rt.trySend(CANVAS, slice(1))).toBe(false);
    await flush();
    expect(FakeSocket.all).toHaveLength(2);
    last().say({ t: "hello" });
    expect(rt.trySend(CANVAS, slice(2))).toBe(true);

    // Dropped after a long quiet spell: no retries until someone draws again.
    clock += 6 * 60_000;
    last().drop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(FakeSocket.all).toHaveLength(2);
    rt.dispose();
  });

  it("hands others' strokes in progress from the socket to its listeners, and drops junk", async () => {
    const srv = server();
    const rt = socket(srv);
    rt.warm(CANVAS);
    await flush();
    last().say({ t: "hello" });
    const got: unknown[] = [];
    const off = rt.onLive((s) => got.push(s));
    const d = {
      projectId: CANVAS,
      userId: "u".repeat(24),
      strokeId: "s",
      seq: 0,
      pts: [1, 2, 1],
      style: { color: 1, size: 4, opacity: 1, erase: false },
      done: false,
    };
    last().say({ t: "live", d });
    last().say({ t: "live", d: { ...d, pts: "nope" } });
    last().say({ t: "live" });
    expect(got).toEqual([d]);
    off();
    last().say({ t: "live", d: { ...d, seq: 1 } });
    expect(got).toHaveLength(1);
    rt.dispose();
  });

  it("dispose clears its idle timer (and every other)", async () => {
    const srv = server();
    const rt = socket(srv);
    rt.warm(CANVAS);
    await flush();
    last().say({ t: "hello" });
    expect(vi.getTimerCount()).toBeGreaterThan(0); // the idle watch
    rt.dispose();
    expect(vi.getTimerCount()).toBe(0);
    clock += 10 * 60_000;
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(rt.stats.idleCloses).toBe(0);
    expect(FakeSocket.all).toHaveLength(1);
  });
});

describe("LiveSender with the realtime socket", () => {
  it("sends over the socket when it can, and posts when it can't", async () => {
    const posts: unknown[] = [];
    const fetchImpl = vi.fn(async (_p: string, init?: RequestInit) => {
      posts.push(JSON.parse(String(init?.body)));
      return new Response(null, { status: 204 });
    }) as unknown as typeof fetch;
    let open = true;
    const sent: unknown[] = [];
    const sender = new LiveSender({
      roomId: ROOM,
      projectId: CANVAS,
      enabled: () => true,
      style: () => ({ color: 0, size: 4, opacity: 1, erase: false }),
      fetchImpl,
      realtime: { trySend: (_id, s) => (open ? (sent.push(s), true) : false) },
    });
    sender.samples("s1", samples(2), 0, null);
    sender.samples("s1", samples(3), 2, "commit");
    expect(sent).toHaveLength(1);
    expect(posts).toHaveLength(0);
    open = false;
    sender.samples("s2", samples(2), 0, null);
    sender.samples("s2", samples(3), 2, "commit");
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ projectId: CANVAS, strokeId: "s2", done: true });
  });
});

describe("RealtimeSocket: holding slices for a grant on its way", () => {
  const OTHER = "c".repeat(24);
  /** A service whose grants come only when the test says (ok, refused), and that logs posts. */
  function gated() {
    const waiting: { projectId: string; answer: (r: Response) => void }[] = [];
    const posts: { projectId: string; seq: number; done: boolean }[] = [];
    let n = 0;
    const fetchImpl = vi.fn(async (path: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}"));
      if (path.endsWith("/realtime"))
        return Response.json({ url: `wss://rt.test/rooms/${ROOM}`, ticket: `tk${++n}` });
      if (path.endsWith("/live-grant"))
        return new Promise<Response>((answer) =>
          waiting.push({ projectId: body.projectId, answer }),
        );
      posts.push(body); // POST /live
      return new Response(null, { status: 204 });
    }) as unknown as typeof fetch;
    const answer = async (projectId: string, ok = true) => {
      const i = waiting.findIndex((w) => w.projectId === projectId);
      const [w] = waiting.splice(i, 1);
      w.answer(
        ok
          ? Response.json({ grant: `g${++n}`, ttlMs: 20_000 })
          : Response.json({ error: { code: "NOT_YOUR_TURN" } }, { status: 403 }),
      );
      await flush();
    };
    const rt = new RealtimeSocket(ROOM, {
      fetchImpl,
      WebSocketImpl: FakeSocket as unknown as typeof WebSocket,
      now: () => clock,
    });
    return { rt, posts, answer, pending: () => waiting.map((w) => w.projectId) };
  }
  /** Open, with a first grant for CANVAS, then a pause long past its 20 s. */
  async function afterPause() {
    const g = gated();
    g.rt.warm(CANVAS);
    await flush();
    last().say({ t: "hello" });
    await g.answer(CANVAS);
    expect(g.rt.trySend(CANVAS, slice(0))).toBe(true); // drawing, then a pause
    clock += 25_000;
    last().sent.length = 0;
    return g;
  }
  const live = () =>
    last()
      .sent.filter((m) => m.t === "live")
      .map((m) => (m.d as { seq: number }).seq);
  /** Sends seq `from`..`to` with a fallback that records the order it was called in. */
  function stroke(rt: RealtimeSocket, from: number, to: number, projectId = CANVAS) {
    const fell: number[] = [];
    const took: boolean[] = [];
    for (let i = from; i <= to; i++)
      took.push(rt.trySend(projectId, { ...slice(i), projectId }, () => fell.push(i)));
    return { fell, took };
  }

  it("after a pause past the grant: waits for the new one, then grant first and slices in order, no POST", async () => {
    const g = await afterPause();
    const s = stroke(g.rt, 1, 4);
    expect(s.took).toEqual([true, true, true, true]); // held, not posted
    expect(live()).toEqual([]);
    expect(g.pending()).toEqual([CANVAS]); // asked once
    await g.answer(CANVAS);
    expect(last().sent[0]).toMatchObject({ t: "grant" });
    expect(live()).toEqual([1, 2, 3, 4]);
    expect(s.fell).toEqual([]);
    // The next slices go straight over the socket.
    expect(g.rt.trySend(CANVAS, slice(5), () => s.fell.push(5))).toBe(true);
    expect(live()).toEqual([1, 2, 3, 4, 5]);
    await vi.advanceTimersByTimeAsync(5_000); // the old wait timer never fires anything
    expect(s.fell).toEqual([]);
  });

  it("refused: every held slice goes by POST, in order, and none over the socket", async () => {
    const g = await afterPause();
    const s = stroke(g.rt, 1, 3);
    await g.answer(CANVAS, false);
    expect(s.fell).toEqual([1, 2, 3]);
    expect(live()).toEqual([]);
  });

  it("too slow: after HOLD_MS they go by POST, in order; a late grant sends nothing twice", async () => {
    const g = await afterPause();
    const s = stroke(g.rt, 1, 3);
    await vi.advanceTimersByTimeAsync(HOLD_MS - 10);
    expect(s.fell).toEqual([]);
    await vi.advanceTimersByTimeAsync(20);
    expect(s.fell).toEqual([1, 2, 3]);
    await g.answer(CANVAS); // arrives late: used for the next slices only
    expect(live()).toEqual([]);
    expect(g.rt.trySend(CANVAS, slice(4), () => s.fell.push(4))).toBe(true);
    expect(live()).toEqual([4]);
    expect(s.fell).toEqual([1, 2, 3]);
  });

  it("the socket closes while they wait: they go by POST at once, in order, once", async () => {
    const g = await afterPause();
    const s = stroke(g.rt, 1, 3);
    const ws = last();
    ws.drop();
    expect(s.fell).toEqual([1, 2, 3]);
    await g.answer(CANVAS);
    await vi.advanceTimersByTimeAsync(HOLD_MS * 2);
    expect(s.fell).toEqual([1, 2, 3]);
    expect(ws.sent.filter((m) => m.t === "live")).toEqual([]);
  });

  it("keeps each canvas's slices apart", async () => {
    const g = await afterPause();
    g.rt.warm(OTHER); // a second canvas, its grant also on its way
    const a = stroke(g.rt, 1, 2);
    const b = stroke(g.rt, 10, 11, OTHER);
    expect([...a.took, ...b.took]).toEqual([true, true, true, true]);
    await g.answer(CANVAS);
    expect(live()).toEqual([1, 2]); // only this canvas's
    await vi.advanceTimersByTimeAsync(HOLD_MS);
    expect(b.fell).toEqual([10, 11]); // the other's waited, then went by POST
    expect(a.fell).toEqual([]);
    expect(live()).toEqual([1, 2]);
  });

  it("holds at most HOLD_MAX: then the held ones go by POST first, and the next is the caller's", async () => {
    const g = await afterPause();
    const s = stroke(g.rt, 1, HOLD_MAX);
    expect(s.took.every(Boolean)).toBe(true);
    const order = s.fell;
    expect(g.rt.trySend(CANVAS, slice(HOLD_MAX + 1), () => order.push(-1))).toBe(false);
    order.push(HOLD_MAX + 1); // the caller posts it now, after the held ones
    expect(order).toEqual(Array.from({ length: HOLD_MAX + 1 }, (_, i) => i + 1));
  });

  it("unchanged while the socket isn't open: no waiting, POST at once", async () => {
    const g = gated();
    g.rt.warm(CANVAS); // the ticket is on its way, no socket yet
    const s = stroke(g.rt, 0, 1);
    expect(s.took).toEqual([false, false]);
    expect(s.fell).toEqual([]); // the caller posts; nothing held
  });

  it("a whole stroke after a pause, through LiveSender: every slice once, the last one done", async () => {
    for (const ok of [true, false]) {
      const g = await afterPause();
      const sender = new LiveSender({
        roomId: ROOM,
        projectId: CANVAS,
        enabled: () => true,
        style: () => ({ color: 0, size: 4, opacity: 1, erase: false }),
        fetchImpl: (async (path: string, init?: RequestInit) => {
          g.posts.push(JSON.parse(String(init?.body)));
          return new Response(null, { status: 204 });
        }) as unknown as typeof fetch,
        realtime: g.rt,
      });
      sender.samples("st", samples(2), 0, null);
      await vi.advanceTimersByTimeAsync(90); // a slice every 90 ms
      sender.samples("st", samples(4), 2, null);
      await vi.advanceTimersByTimeAsync(90);
      sender.samples("st", samples(6), 4, "commit"); // pen up: the done slice
      await g.answer(CANVAS, ok);
      const viaSocket = last()
        .sent.filter((m) => m.t === "live")
        .map((m) => m.d as { seq: number; done: boolean });
      const got = ok ? viaSocket : g.posts;
      expect(got.map((d) => d.seq)).toEqual([0, 1, 2]);
      expect(got.map((d) => d.done)).toEqual([false, false, true]);
      expect((ok ? g.posts : viaSocket).length).toBe(0); // never both ways
      g.rt.dispose();
    }
  });
});

describe("RoomConnection: a slice from the socket and the stream both", () => {
  it("reaches the canvas's listeners once, whichever path brings it first", () => {
    const conn = new RoomConnection({ serverNow: new Date().toISOString() } as unknown as RoomDTO);
    const got: LiveSlice[] = [];
    conn.onLive(CANVAS, (s) => got.push(s));
    const s = (seq: number, userId = "u".repeat(24)): LiveSlice => ({
      projectId: CANVAS,
      userId,
      strokeId: "st",
      seq,
      pts: [1, 1, 1],
      style: { color: 1, size: 4, opacity: 1, erase: false },
      done: false,
    });
    conn.receiveLive(s(0)); // over the socket
    conn.receiveLive(s(0)); // and again through the room stream
    conn.receiveLive(s(1));
    conn.receiveLive(s(0, "v".repeat(24))); // someone else's stroke with the same id
    expect(got.map((x) => [x.userId[0], x.seq])).toEqual([
      ["u", 0],
      ["u", 1],
      ["v", 0],
    ]);
  });
});
