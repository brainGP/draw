import { afterEach, expect, it, vi } from "vitest";
import { RoomConnection } from "@/lib/rooms/connection";
import type { RoomDTO } from "@/lib/rooms/schemas";

class Source {
  static CLOSED = 2;
  static all: Source[] = [];
  readonly events = new Map<string, (e: { data: string }) => void>();
  readyState = 1;
  onerror: (() => void) | null = null;
  close = vi.fn();
  constructor() {
    Source.all.push(this);
  }
  addEventListener(type: string, cb: (e: { data: string }) => void) {
    this.events.set(type, cb);
  }
  send(type: string, value: unknown) {
    this.events.get(type)?.({ data: JSON.stringify(value) });
  }
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  Source.all = [];
});

it("never mixes preview epochs, including late pre-checkpoint Fly slices", () => {
  const conn = new RoomConnection({
    id: "a".repeat(24),
    serverNow: new Date().toISOString(),
    rev: 1,
  } as RoomDTO);
  const old = vi.fn(),
    fresh = vi.fn();
  const offOld = conn.onLive("p", old),
    offFresh = conn.onLive("p", fresh, 1);
  const slice = {
    projectId: "p",
    userId: "u",
    strokeId: "same-id",
    seq: 1,
    pts: [],
    style: { color: 0, size: 1, opacity: 1, erase: false },
    done: false,
  };
  conn.receiveLive(slice);
  conn.receiveLive({ ...slice, epoch: 1 });
  expect(old).toHaveBeenCalledOnce();
  expect(fresh).toHaveBeenCalledOnce();
  expect(fresh.mock.calls[0][0].epoch).toBe(1);
  conn.receiveLive(slice); // duplicate copy through Redis is still suppressed
  expect(old).toHaveBeenCalledOnce();
  offOld();
  offFresh();
});

it("routes versioned updates and epoch notifications without losing generation identity", () => {
  vi.stubGlobal("EventSource", Source);
  const conn = new RoomConnection({
    id: "a".repeat(24),
    serverNow: new Date().toISOString(),
    rev: 1,
  } as RoomDTO);
  const update = vi.fn(),
    epoch = vi.fn();
  const off = conn.onUpdate("p", update),
    offEpoch = conn.onEpoch("p", epoch);
  conn.open();
  Source.all[0].send("epoch-update", { projectId: "p", epoch: 2, data: "AAA=" });
  expect(update).toHaveBeenCalledWith(new Uint8Array([0, 0]), null, 2);
  Source.all[0].send("canvas-epoch", { projectId: "p", epoch: 2 });
  expect(epoch).toHaveBeenCalledWith(2);
  off();
  offEpoch();
  Source.all[0].send("epoch-update", { projectId: "p", epoch: 3, data: "AAA=" });
  Source.all[0].send("canvas-epoch", { projectId: "p", epoch: 3 });
  expect(update).toHaveBeenCalledTimes(1);
  expect(epoch).toHaveBeenCalledTimes(1);
  conn.close();
});

it("ignores queued events/errors from closed and replaced EventSource instances", () => {
  vi.stubGlobal("EventSource", Source);
  const conn = new RoomConnection({
    id: "a".repeat(24),
    serverNow: new Date().toISOString(),
    rev: 1,
  } as RoomDTO);
  const removed = vi.fn(),
    synced = vi.fn(),
    updates = vi.fn();
  const off = conn.onRemoved(removed),
    offSync = conn.onSynced(synced),
    offUpdate = conn.onUpdate("p", updates);
  conn.open();
  conn.open();
  expect(Source.all).toHaveLength(1);
  const old = Source.all[0];
  conn.close();
  conn.open();
  const fresh = Source.all[1];
  old.send("removed", {});
  old.send("resync", {});
  old.send("presence", { key: "stale", userId: "other", online: true });
  old.send("update", { projectId: "p", data: "AAA=" });
  old.readyState = Source.CLOSED;
  old.onerror?.();
  expect(removed).not.toHaveBeenCalled();
  expect(synced).not.toHaveBeenCalled();
  expect(updates).not.toHaveBeenCalled();
  expect(conn.online.size).toBe(0);
  expect(fresh.close).not.toHaveBeenCalled();
  fresh.send("resync", {});
  expect(synced).toHaveBeenCalledOnce();
  off();
  offSync();
  offUpdate();
  conn.close();
});

it("close cancels retries and a reopening creates only one new connection", () => {
  vi.useFakeTimers();
  vi.stubGlobal("EventSource", Source);
  const conn = new RoomConnection({
    id: "a".repeat(24),
    serverNow: new Date().toISOString(),
    rev: 1,
  } as RoomDTO);
  conn.open();
  Source.all[0].readyState = Source.CLOSED;
  Source.all[0].onerror?.();
  conn.close();
  vi.advanceTimersByTime(60_000);
  expect(Source.all).toHaveLength(1);
  conn.open();
  conn.open();
  expect(Source.all).toHaveLength(2);
  conn.close();
});
