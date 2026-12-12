import { describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { createDocStore, lassoFillOp, type YDocStore } from "@drawtogether/engine";
import { CanvasSync } from "@/lib/drawing/canvas-sync";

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
  const state = { offline: false, refuse: false, posts: 0 };
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    if (state.offline) throw new TypeError("Failed to fetch");
    const body = new Uint8Array(init!.body as ArrayBuffer);
    if (url.endsWith("/sync")) {
      return new Response(
        Y.encodeStateAsUpdate(doc, body.byteLength ? body : undefined) as BodyInit,
        {
          headers: { "X-State-Vector": Buffer.from(Y.encodeStateVector(doc)).toString("base64") },
        },
      );
    }
    state.posts++;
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
});
