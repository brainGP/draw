import { gunzipSync, gzipSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { createDocStore, lassoFillOp, type YDocStore } from "@drawtogether/engine";
import {
  CanvasRecoveryError,
  CanvasSync,
  NEAR_FULL_AT,
  nearFullNotice,
} from "@/lib/drawing/canvas-sync";

function initialized() {
  const s = createDocStore();
  s.initialize(
    { width: 100, height: 100, background: { color: 0xffffff, transparent: false }, createdAt: 0 },
    { name: "Layer 1", createdBy: "u1" },
  );
  return s;
}

function draw(store: YDocStore, x = 0) {
  const op = lassoFillOp([x, 0, x + 20, 0, x + 20, 20], 0, "u1")!;
  store.transact("local", (tx) => tx.addOp(store.layers()[0].id, op));
}

/** A fake server holding one Yjs doc, answering /sync and /updates like the real routes. */
function fakeServer(seed: YDocStore) {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, seed.encodeDiff());
  const state = {
    offline: false,
    refuse: false,
    full: false,
    posts: 0,
    gzipped: 0,
    gzippedReplies: 0,
    postTimes: [] as number[],
  };
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    if (state.offline) throw new TypeError("Failed to fetch");
    let body = new Uint8Array(init!.body as ArrayBuffer);
    const headers = (init!.headers ?? {}) as Record<string, string>;
    if (headers["X-Body-Encoding"] === "gzip") {
      state.gzipped++;
      body = new Uint8Array(gunzipSync(body));
    }
    if (url.endsWith("/sync")) {
      // Like the real route: gzipped when large and the client asks for it.
      const reply = Y.encodeStateAsUpdate(doc, body.byteLength ? body : undefined);
      const zip = headers["X-Accept-Body-Encoding"] === "gzip" && reply.byteLength > 2048;
      if (zip) state.gzippedReplies++;
      return new Response((zip ? new Uint8Array(gzipSync(reply)) : reply) as BodyInit, {
        headers: {
          "X-State-Vector": Buffer.from(Y.encodeStateVector(doc)).toString("base64"),
          ...(zip ? { "X-Body-Encoding": "gzip" } : {}),
        },
      });
    }
    state.posts++;
    state.postTimes.push(Date.now());
    if (state.full)
      return Response.json(
        {
          error: {
            code: "CANVAS_HISTORY_TOO_LARGE",
            message:
              "This canvas has too much history to take more changes. Its saved artwork is unchanged.",
          },
        },
        { status: 413 },
      );
    if (state.refuse)
      return Response.json(
        { error: { message: "It's not your turn on this canvas" } },
        { status: 403 },
      );
    Y.applyUpdate(doc, body);
    return Response.json({ id: "x" }, { status: 201 });
  });
  return { doc, state, fetchImpl: fetchImpl as unknown as typeof fetch };
}

const count = (doc: Y.Doc) => {
  const layers = doc.getMap("layers") as Y.Map<Y.Map<unknown>>;
  let n = 0;
  for (const l of layers.values()) n += (l.get("ops") as Y.Array<unknown>).length;
  return n;
};

describe("CanvasSync", () => {
  it("allows a slow snapshot with continuing progress beyond 15 seconds", async () => {
    vi.useFakeTimers();
    const source = initialized();
    draw(source);
    const bytes = source.encodeDiff(),
      store = createDocStore();
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const response = new Response(
      new ReadableStream<Uint8Array>({
        start(c) {
          controller = c;
        },
      }),
    );
    const sync = new CanvasSync({
      store,
      projectId: "p",
      connection: null,
      fetchImpl: (async () => response) as typeof fetch,
    });
    try {
      const pulling = sync.pull();
      await vi.advanceTimersByTimeAsync(10_000);
      controller.enqueue(bytes.slice(0, Math.floor(bytes.length / 2)));
      await vi.advanceTimersByTimeAsync(10_000);
      controller.enqueue(bytes.slice(Math.floor(bytes.length / 2)));
      controller.close();
      await pulling;
      expect(count(store.doc)).toBe(1);
      expect(sync.recovery).toBeNull();
    } finally {
      await sync.dispose();
      source.destroy();
      source.doc.destroy();
      store.destroy();
      store.doc.destroy();
      vi.useRealTimers();
    }
  });
  it("refuses a different response epoch before changing local artwork", async () => {
    const store = initialized(),
      before = store.encodeDiff();
    const other = initialized();
    draw(other);
    const sync = new CanvasSync({
      store,
      projectId: "p",
      epoch: 1,
      connection: null,
      fetchImpl: (async (_url, init) => {
        expect(new Headers(init?.headers).get("X-Canvas-Epoch")).toBe("1");
        return new Response(other.encodeDiff() as BodyInit, { headers: { "X-Canvas-Epoch": "2" } });
      }) as typeof fetch,
    });
    await expect(sync.pull()).rejects.toMatchObject({ code: "CANVAS_EPOCH_CHANGED" });
    expect(store.encodeDiff()).toEqual(before);
    await sync.dispose();
    for (const s of [store, other]) {
      s.destroy();
      s.doc.destroy();
    }
  });

  it("preserves an in-flight queued batch when an epoch event arrives before its acknowledgement", async () => {
    vi.useFakeTimers();
    const store = initialized(),
      before = store.encodeStateVector();
    let onEpoch: ((epoch: number) => void) | undefined;
    let reply!: (res: Response) => void;
    const request = new Promise<Response>((resolve) => {
      reply = resolve;
    });
    const fetchImpl = vi.fn(async () => request);
    const connection = {
      onUpdate: () => () => {},
      onSynced: () => () => {},
      onEpoch: (_id: string, cb: (epoch: number) => void) => {
        onEpoch = cb;
        return () => {};
      },
    } as unknown as import("@/lib/rooms/connection").RoomConnection;
    const sync = new CanvasSync({
      store,
      projectId: "p",
      connection,
      fetchImpl: fetchImpl as typeof fetch,
    });
    sync.start(before);
    draw(store);
    const saved = store.encodeDiff();
    const flushing = sync.flush();
    await Promise.resolve();
    expect(fetchImpl).toHaveBeenCalledOnce();
    onEpoch!(1);
    reply(Response.json({ id: "saved-before-checkpoint" }));
    await flushing;
    expect(sync.recovery?.code).toBe("CANVAS_EPOCH_CHANGED");
    expect(sync.pending).toBe(true);
    expect(store.encodeDiff()).toEqual(saved);
    await sync.flush();
    expect(fetchImpl).toHaveBeenCalledOnce();
    await sync.dispose();
    store.destroy();
    store.doc.destroy();
    vi.useRealTimers();
  });

  it("stages malformed remote state without changing the active document", async () => {
    const seed = initialized();
    const server = fakeServer(seed);
    const store = createDocStore();
    store.applyRemoteUpdate(seed.encodeDiff());
    const before = store.encodeDiff();
    server.doc.getMap("layers").set(store.layerIds()[0], 1);
    const problems: unknown[] = [];
    const sync = new CanvasSync({
      store,
      projectId: "p",
      connection: null,
      fetchImpl: server.fetchImpl,
      onProblem: (p) => problems.push(p),
    });
    await expect(sync.pull()).rejects.toBeInstanceOf(CanvasRecoveryError);
    expect(store.encodeDiff()).toEqual(before);
    expect(problems.at(-1)).toMatchObject({ kind: "recovery", code: "CANVAS_RECOVERY_REQUIRED" });
    sync.start(new Uint8Array());
    await sync.flush();
    await sync.dispose();
    expect(server.state.posts).toBe(0);
  });

  it.each(["CANVAS_RECOVERY_REQUIRED", "CANVAS_SCHEMA_UNSUPPORTED", "CANVAS_PROCESSING_REQUIRED"])(
    "preserves unsent changes and stops automatic sends after %s",
    async (code) => {
      const server = fakeServer(initialized());
      const store = createDocStore();
      let restricted = false;
      let posts = 0;
      const fetchImpl: typeof fetch = async (url, init) => {
        if (String(url).endsWith("/updates")) {
          posts++;
          if (restricted)
            return Response.json(
              { error: { code, message: "Read-only recovery" } },
              { status: 409 },
            );
        }
        return server.fetchImpl(url, init);
      };
      const problems: unknown[] = [];
      const sync = new CanvasSync({
        store,
        projectId: "p",
        connection: null,
        fetchImpl,
        onProblem: (p) => problems.push(p),
      });
      sync.start(await sync.pull());
      draw(store);
      const before = store.encodeDiff();
      restricted = true;
      await sync.flush();
      expect(sync.pending).toBe(true);
      expect(store.encodeDiff()).toEqual(before);
      expect(problems.at(-1)).toMatchObject({ kind: "recovery", code });
      await sync.flush();
      await sync.dispose();
      expect(posts).toBe(1);
      expect(sync.pending).toBe(true);
    },
  );

  it("treats recovery responses on pull as terminal rather than offline bootstrap", async () => {
    const store = initialized();
    const before = store.encodeDiff();
    const sync = new CanvasSync({
      store,
      projectId: "p",
      connection: null,
      fetchImpl: async () =>
        Response.json(
          { error: { code: "CANVAS_RECOVERY_REQUIRED", message: "Read-only recovery" } },
          { status: 409 },
        ),
    });
    await expect(sync.pull()).rejects.toMatchObject({ code: "CANVAS_RECOVERY_REQUIRED" });
    expect(store.encodeDiff()).toEqual(before);
    expect(sync.recovery).not.toBeNull();
    await sync.dispose();
  });

  it("loads the server copy, then sends local strokes in one batch", async () => {
    const server = fakeServer(initialized());
    const store = createDocStore();
    const sync = new CanvasSync({
      store,
      projectId: "p",
      connection: null,
      fetchImpl: server.fetchImpl,
    });
    const sv = await sync.pull();
    expect(store.initialized).toBe(true);
    sync.start(sv);
    draw(store);
    draw(store, 30);
    await sync.flush();
    expect(server.state.posts).toBe(1);
    expect(count(server.doc)).toBe(2);
    await sync.dispose();
  });

  it("keeps changes while offline and sends them when back", async () => {
    vi.useFakeTimers();
    try {
      const server = fakeServer(initialized());
      const store = createDocStore();
      const problems: unknown[] = [];
      const sync = new CanvasSync({
        store,
        projectId: "p",
        connection: null,
        fetchImpl: server.fetchImpl,
        onProblem: (p) => problems.push(p),
      });
      sync.start(await sync.pull());
      server.state.offline = true;
      draw(store);
      await sync.flush();
      expect(problems.at(-1)).toEqual({ kind: "pending" });
      expect(sync.pending).toBe(true);
      server.state.offline = false;
      await vi.advanceTimersByTimeAsync(1_100);
      expect(count(server.doc)).toBe(1);
      expect(problems.at(-1)).toBeNull();
      await sync.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports a refused change and doesn't retry it", async () => {
    const server = fakeServer(initialized());
    const store = createDocStore();
    const problems: unknown[] = [];
    const sync = new CanvasSync({
      store,
      projectId: "p",
      connection: null,
      fetchImpl: server.fetchImpl,
      onProblem: (p) => problems.push(p),
    });
    sync.start(await sync.pull());
    server.state.refuse = true;
    draw(store);
    await sync.flush();
    expect(problems.at(-1)).toEqual({
      kind: "rejected",
      message: "It's not your turn on this canvas",
    });
    expect(sync.pending).toBe(false);
    await sync.dispose();
    expect(server.state.posts).toBe(1);
  });

  it("a full canvas preserves unacknowledged changes without sending again, while remote changes still arrive", async () => {
    vi.useFakeTimers();
    try {
      const server = fakeServer(initialized());
      const store = createDocStore();
      const problems: unknown[] = [];
      const sync = new CanvasSync({
        store,
        projectId: "p",
        connection: null,
        fetchImpl: server.fetchImpl,
        onProblem: (p) => problems.push(p),
      });
      sync.start(await sync.pull());
      server.state.full = true;
      draw(store);
      await sync.flush();
      expect(problems).toEqual([
        {
          kind: "full",
          message:
            "This canvas has too much history to take more changes. Its saved artwork is unchanged.",
        },
      ]);
      expect(sync.full).not.toBeNull();
      expect(sync.pending).toBe(true); // retained for recovery, never automatically replayed
      expect(server.state.posts).toBe(1);
      // Later local changes are neither sent nor retried, even after the timers run.
      draw(store, 30);
      await sync.flush();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(server.state.posts).toBe(1);
      expect(problems).toHaveLength(1);
      // Someone else's change (stored before the canvas filled up) still arrives.
      const other = createDocStore();
      other.applyRemoteUpdate(Y.encodeStateAsUpdate(server.doc));
      draw(other, 60);
      Y.applyUpdate(server.doc, other.encodeDiff());
      await sync.pull();
      expect(count(store.doc)).toBe(3);
      await sync.dispose();
      expect(server.state.posts).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("passes on how full a room canvas's history is, from the first sync and every stored change", async () => {
    const server = fakeServer(initialized());
    const answers: (string | number)[] = ["0.5", 0.81, "not a number"];
    const fetchImpl: typeof fetch = async (url, init) => {
      const res = await server.fetchImpl(url, init);
      const used = answers.shift() ?? null;
      if (String(url).endsWith("/sync")) {
        const headers = new Headers(res.headers);
        if (used !== null) headers.set("X-History-Used", String(used));
        return new Response(await res.arrayBuffer(), { headers });
      }
      const body = (await res.json()) as Record<string, unknown>;
      return Response.json({ ...body, historyUsed: used }, { status: res.status });
    };
    const seen: number[] = [];
    const store = createDocStore();
    const sync = new CanvasSync({
      store,
      projectId: "p",
      connection: null,
      fetchImpl,
      onHistoryUsed: (used) => seen.push(used),
    });
    expect(sync.historyUsed).toBeNull();
    sync.start(await sync.pull());
    expect(seen).toEqual([0.5]);
    draw(store);
    await sync.flush();
    expect(seen).toEqual([0.5, 0.81]);
    // A malformed answer is ignored; the last good figure stands.
    draw(store, 30);
    await sync.flush();
    expect(seen).toEqual([0.5, 0.81]);
    expect(sync.historyUsed).toBe(0.81);
    expect(server.state.posts).toBe(2);
    await sync.dispose();
  });

  it("near full: a calm notice from 80%, never claiming 100%", () => {
    expect(NEAR_FULL_AT).toBe(0.8);
    expect(nearFullNotice(null)).toBeNull();
    expect(nearFullNotice(0.79)).toBeNull();
    expect(nearFullNotice(0.8)).toMatch(/^This canvas is 80% full\. /);
    expect(nearFullNotice(0.93)).toMatch(/^This canvas is 93% full\. /);
    expect(nearFullNotice(1.4)).toMatch(/^This canvas is 99% full\. /);
    expect(nearFullNotice(0.8)).toContain("everything on it stays");
  });

  it("starts without the server's state vector (first sync timed out) and still sends", async () => {
    const server = fakeServer(initialized());
    const store = createDocStore();
    store.applyRemoteUpdate(Y.encodeStateAsUpdate(server.doc));
    draw(store); // drawn while the first sync failed: the server lacks it
    const sync = new CanvasSync({
      store,
      projectId: "p",
      connection: null,
      fetchImpl: server.fetchImpl,
    });
    expect(() => sync.start(new Uint8Array())).not.toThrow();
    await vi.waitFor(() => expect(count(server.doc)).toBe(1));
    await sync.dispose();
  });

  describe("solo canvases", () => {
    it("never report a history budget (solo canvases have none)", async () => {
      const server = fakeServer(initialized());
      const fetchImpl: typeof fetch = async (url, init) => {
        const res = await server.fetchImpl(url, init);
        if (!String(url).endsWith("/sync")) return res;
        const headers = new Headers(res.headers);
        headers.set("X-History-Used", "0.9");
        return new Response(await res.arrayBuffer(), { headers });
      };
      const seen: number[] = [];
      const sync = new CanvasSync({
        store: createDocStore(),
        projectId: "p",
        connection: null,
        mode: "solo",
        fetchImpl,
        onHistoryUsed: (used) => seen.push(used),
      });
      await sync.pull();
      expect(seen).toEqual([]);
      expect(sync.historyUsed).toBeNull();
      await sync.dispose();
    });

    it("saves 2 s after a pause, and at least every 10 s while drawing", async () => {
      vi.useFakeTimers();
      try {
        const server = fakeServer(initialized());
        const store = createDocStore();
        const sync = new CanvasSync({
          store,
          projectId: "p",
          connection: null,
          mode: "solo",
          fetchImpl: server.fetchImpl,
        });
        sync.start(await sync.pull());
        const t0 = Date.now();
        draw(store);
        await vi.advanceTimersByTimeAsync(1_500);
        draw(store, 10); // pushes the save back
        await vi.advanceTimersByTimeAsync(1_900);
        expect(server.state.posts).toBe(0);
        await vi.advanceTimersByTimeAsync(200);
        expect(server.state.posts).toBe(1);
        expect(count(server.doc)).toBe(2);

        // Drawing without a pause still saves within 10 s.
        const t1 = Date.now();
        for (let i = 0; i < 14; i++) {
          draw(store, 20 + i);
          await vi.advanceTimersByTimeAsync(1_000);
        }
        expect(server.state.posts).toBeGreaterThanOrEqual(2);
        expect(server.state.postTimes[1] - t1).toBeLessThanOrEqual(10_000);
        expect(t1 - t0).toBeGreaterThan(0);
        await sync.dispose();
        expect(count(server.doc)).toBe(16);
      } finally {
        vi.useRealTimers();
      }
    });

    it("sends a canvas the server doesn't have yet, gzipped when large", async () => {
      const server = fakeServer(createDocStore()); // nothing saved online yet
      const store = initialized();
      for (let i = 0; i < 150; i++) draw(store, i); // drawn before server saves existed
      const sync = new CanvasSync({
        store,
        projectId: "p",
        connection: null,
        mode: "solo",
        fetchImpl: server.fetchImpl,
      });
      sync.start(await sync.pull());
      await sync.flush();
      expect(count(server.doc)).toBe(150);
      expect(server.state.gzipped).toBe(1);
      await sync.dispose();

      // Another device downloads it gzipped and gets every stroke.
      const other = createDocStore();
      const sync2 = new CanvasSync({
        store: other,
        projectId: "p",
        connection: null,
        mode: "solo",
        fetchImpl: server.fetchImpl,
      });
      await sync2.pull();
      expect(server.state.gzippedReplies).toBe(1);
      expect(count(other.doc)).toBe(150);
      await sync2.dispose();
    });
  });
});

it("serializes competing flush waiters and acknowledges only their own batch", async () => {
  const store = initialized();
  const seed = store.encodeDiff();
  const bodies: Uint8Array[] = [];
  const releases: (() => void)[] = [];
  let active = 0,
    peak = 0;
  const sync = new CanvasSync({
    store,
    projectId: "flush-race",
    connection: null,
    fetchImpl: vi.fn(async (_url, init) => {
      bodies.push(new Uint8Array(init!.body as Uint8Array));
      peak = Math.max(peak, ++active);
      // A local edit during the second request must not be acknowledged by it.
      if (bodies.length === 2) draw(store, 40);
      return new Promise<Response>((resolve) =>
        releases.push(() => {
          active--;
          resolve(new Response(null, { status: 201 }));
        }),
      );
    }),
  });
  sync.start(store.encodeStateVector());
  draw(store);
  const first = sync.flush();
  await vi.waitFor(() => expect(bodies).toHaveLength(1));
  const second = sync.flush(),
    third = sync.flush();
  draw(store, 20);
  releases[0]();
  await vi.waitFor(() => expect(bodies).toHaveLength(2));
  expect(peak).toBe(1);
  expect(sync.pending).toBe(true);
  releases[1]();
  await vi.waitFor(() => expect(bodies).toHaveLength(3));
  expect(peak).toBe(1);
  expect(sync.pending).toBe(true);
  releases[2]();
  await Promise.all([first, second, third]);
  expect(sync.pending).toBe(false);
  const remote = new Y.Doc();
  Y.applyUpdate(remote, seed);
  for (const update of [...bodies, ...bodies]) Y.applyUpdate(remote, update);
  expect(count(remote)).toBe(3); // duplicate delivery does not duplicate artwork
  await sync.dispose();
  remote.destroy();
  store.destroy();
  store.doc.destroy();
});
