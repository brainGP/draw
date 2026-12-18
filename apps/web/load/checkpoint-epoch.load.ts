/** Protocol consistency across two actual local Next instances, never production. */
import { mongo } from "mongoose";
import * as Y from "yjs";
import { createDocStore, lassoFillOp } from "@drawtogether/engine";
import { expect, it, vi } from "vitest";
import { BotCanvas, call, makeBots, openStream, penPath, setupRoom, startEnv } from "./harness";

vi.mock("server-only", () => ({}));

it("fences checkpoint/append across instances, preserves originals and notifies both streams", async () => {
  vi.stubEnv("INSTANCES", "2");
  vi.stubEnv("F6_CHECKPOINT_TEST", "true");
  const env = await startEnv(3225);
  const streams: ReturnType<typeof openStream>[] = [];
  const stores: ReturnType<typeof createDocStore>[] = [];
  try {
    const people = await makeBots(env, 2, "epoch");
    const room = await setupRoom(env, people, "shared"),
      id = room.participants[0].canvasId!;
    const projectId = new mongo.ObjectId(id);
    const device = await BotCanvas.open(env, people[0], id);
    stores.push(device.store);
    const before = device.store.encodeStateVector();
    device.store.transact("local", (tx) => {
      const layer = tx.addLayer({ name: "Deleted", createdBy: people[0].id });
      tx.addOp(layer, lassoFillOp([10, 10, 100, 10, 100, 100], 0xff3366, people[0].id)!);
      tx.deleteLayer(layer);
    });
    expect(
      (
        await call(env, people[0], `/api/projects/${id}/updates`, {
          bytes: device.store.encodeDiff(before),
        })
      ).status,
    ).toBe(201);
    const original = await env.db
      .collection("canvasupdates")
      .find({ projectId })
      .sort({ _id: 1 })
      .toArray();
    const saved = JSON.stringify(original);
    const events: { instance: number; event: string }[] = [];
    for (const [instance, base] of env.bases.entries()) {
      const stream = openStream({ ...env, base }, people[0], room.id, (event) => {
        events.push({ instance, event });
      });
      streams.push(stream);
    }
    await Promise.all(streams.map((stream) => stream.hello));
    const preview = await call(env, people[0], `/api/projects/${id}/checkpoint`, {
      json: { epoch: 0 },
    });
    expect(preview.status).toBe(200);
    const revision = (preview.json as { revision: number }).revision;
    const update = device.stroke(penPath(20, 100, 100, 77), 0x3366ff);
    const op = device.store.ops(device.store.layerIds()[0]).at(-1)!;
    const [append, checkpoint] = await Promise.all([
      call({ ...env, base: env.bases[1] }, people[0], `/api/projects/${id}/updates`, {
        bytes: update,
      }),
      call(env, people[0], `/api/projects/${id}/checkpoint`, {
        json: { epoch: 0, revision, requestId: crypto.randomUUID(), confirmResetUndo: true },
      }),
    ]);
    expect([append.status, checkpoint.status].sort()).toEqual(
      append.status === 201 ? [201, 409] : [200, 409],
    );
    if (append.status === 201) {
      const fresh = await call(env, people[0], `/api/projects/${id}/checkpoint`, {
        json: { epoch: 0 },
      });
      expect(fresh.status).toBe(200);
      expect(
        (
          await call({ ...env, base: env.bases[1] }, people[0], `/api/projects/${id}/checkpoint`, {
            json: {
              epoch: 0,
              revision: (fresh.json as { revision: number }).revision,
              requestId: crypto.randomUUID(),
              confirmResetUndo: true,
            },
          })
        ).status,
      ).toBe(200);
    }
    await vi.waitFor(
      () => {
        expect(events.some((e) => e.instance === 0 && e.event === "canvas-epoch")).toBe(true);
        expect(events.some((e) => e.instance === 1 && e.event === "canvas-epoch")).toBe(true);
      },
      { timeout: 10_000 },
    );
    expect(
      JSON.stringify(
        await env.db
          .collection("canvasupdates")
          .find({ _id: { $in: original.map((row) => row._id) } })
          .sort({ _id: 1 })
          .toArray(),
      ),
    ).toBe(saved);
    for (const base of env.bases) {
      expect(
        (await call({ ...env, base }, people[0], `/api/projects/${id}/updates`, { bytes: update }))
          .status,
      ).toBe(409);
      const result = await fetch(`${base}/api/projects/${id}/sync`, {
        method: "POST",
        headers: {
          cookie: `authjs.session-token=${people[0].cookie}`,
          origin: base,
          "Content-Type": "application/octet-stream",
          "X-Canvas-Epoch": "1",
        },
        body: new Uint8Array(),
      });
      expect(result.status).toBe(200);
      expect(result.headers.get("X-Canvas-Epoch")).toBe("1");
      const current = createDocStore();
      stores.push(current);
      Y.applyUpdate(current.doc, new Uint8Array(await result.arrayBuffer()));
      expect(current.canUndo()).toBe(false);
      const ids = current.layerIds().flatMap((layer) => current.ops(layer).map((op) => op.id));
      expect(ids.includes(op.id)).toBe(append.status === 201);
    }
  } finally {
    for (const stream of streams) stream.close();
    for (const store of stores) {
      store.destroy();
      store.doc.destroy();
    }
    await env.stop();
    vi.unstubAllEnvs();
  }
});
