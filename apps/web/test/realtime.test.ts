import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { RoomBus, type BusEvent } from "@/lib/realtime/bus";
import { joinPresence, onlineKeys, sweepPresence } from "@/lib/realtime/presence";
import { RealtimeUnavailable, RedisTransport } from "@/lib/realtime/transport";
import { startTestRedis, type TestRedis } from "./helpers/redis";

/**
 * The Redis room bus against a real redis-server. Each RoomBus with its own RedisTransport
 * stands for one server instance: its own command and subscriber connections, its own
 * instance id, nothing shared in memory.
 */
let redis: TestRedis;
const buses: RoomBus[] = [];
const PREFIX = `rt${Math.random().toString(36).slice(2, 8)}:`;

function instance() {
  const bus = new RoomBus(new RedisTransport(redis.url), PREFIX);
  buses.push(bus);
  return bus;
}

const ROOM_A = "a".repeat(24);
const ROOM_B = "b".repeat(24);

const slice = (roomId: string, seq: number, userId = "u".repeat(24)) =>
  ({
    type: "live" as const,
    roomId,
    projectId: "p".repeat(24),
    userId,
    strokeId: "s1",
    seq,
    pts: [1, 2, 0.5],
    style: { color: 0x112233, size: 8, opacity: 1, erase: false },
    done: false,
  }) satisfies BusEvent;

beforeAll(async () => {
  process.env.REDIS_PREFIX = PREFIX;
  redis = await startTestRedis();
});
afterEach(async () => {
  await Promise.all(buses.splice(0).map((b) => b.close()));
});
afterAll(async () => {
  await redis?.dispose();
});

describe("room bus across instances", () => {
  it("delivers a room's events to that room on every instance, and nowhere else", async () => {
    const one = instance();
    const two = instance();
    const three = instance();
    const gotA2: BusEvent[] = [];
    const gotA3: BusEvent[] = [];
    const gotB: BusEvent[] = [];
    const s1 = two.subscribe(ROOM_A, (e) => gotA2.push(e));
    const s2 = three.subscribe(ROOM_A, (e) => gotA3.push(e));
    const s3 = three.subscribe(ROOM_B, (e) => gotB.push(e));
    expect(await Promise.all([s1.ready, s2.ready, s3.ready])).toEqual([true, true, true]);

    await one.publish(slice(ROOM_A, 1));
    await one.publish(slice(ROOM_A, 2));
    await vi.waitFor(() => {
      expect(gotA2.map((e) => (e as { seq: number }).seq)).toEqual([1, 2]);
      expect(gotA3.map((e) => (e as { seq: number }).seq)).toEqual([1, 2]);
    });
    // The room comes from the channel, never from the message.
    expect(gotA2.every((e) => e.roomId === ROOM_A)).toBe(true);
    await new Promise((r) => setTimeout(r, 100));
    expect(gotB).toEqual([]);
  });

  it("parses each message once per instance: every connection gets the same object", async () => {
    const one = instance();
    const two = instance();
    const got: BusEvent[] = [];
    const subs = [1, 2, 3].map(() => two.subscribe(ROOM_A, (e) => got.push(e)));
    await Promise.all(subs.map((s) => s.ready));
    await one.publish(slice(ROOM_A, 1));
    await vi.waitFor(() => expect(got).toHaveLength(3));
    expect(got[0]).toBe(got[1]);
    expect(got[1]).toBe(got[2]);
    expect(two.stats.received).toBe(1);
  });

  it("subscribes a room once per instance and unsubscribes when its last listener leaves", async () => {
    const one = instance();
    const two = instance();
    const got: BusEvent[] = [];
    const a = two.subscribe(ROOM_A, (e) => got.push(e));
    const b = two.subscribe(ROOM_A, () => {});
    await Promise.all([a.ready, b.ready]);
    const subs = async () =>
      (await one.transport.command(["PUBSUB", "NUMSUB", one.channel(ROOM_A)])) as [string, number];
    expect((await subs())[1]).toBe(1);
    a.close();
    a.close(); // closing twice is harmless
    expect((await subs())[1]).toBe(1);
    b.close();
    await vi.waitFor(async () => expect((await subs())[1]).toBe(0));
    await one.publish(slice(ROOM_A, 9));
    await new Promise((r) => setTimeout(r, 100));
    expect(got).toEqual([]);
  });

  it("drops repeated and malformed messages", async () => {
    const two = instance();
    const got: BusEvent[] = [];
    await two.subscribe(ROOM_A, (e) => got.push(e)).ready;
    const ch = two.channel(ROOM_A);
    const wire = JSON.stringify({
      v: 1,
      src: "other",
      n: 5,
      t: "live",
      d: { ...slice(ROOM_A, 1), roomId: undefined },
    });
    const raw = new RedisTransport(redis.url);
    try {
      await raw.publish(ch, wire);
      await raw.publish(ch, wire); // the same message again
      await raw.publish(ch, "not json");
      await raw.publish(
        ch,
        JSON.stringify({ v: 1, src: "other", n: 6, t: "live", d: { pts: "x" } }),
      );
      await raw.publish(ch, JSON.stringify({ v: 1, src: "other", n: 7, t: "admin", d: {} }));
      await vi.waitFor(() => expect(two.stats.received).toBe(5));
    } finally {
      await raw.close();
    }
    expect(got).toHaveLength(1);
    expect(two.stats.duplicates).toBe(1);
    expect(two.stats.dropped).toBe(3);
  });

  it("refuses channel names built from anything but a room id", () => {
    const one = instance();
    expect(() => one.channel("*")).toThrow();
    expect(() => one.channel(`${ROOM_A}:x`)).toThrow();
  });
});

describe("Redis outage", () => {
  it("says so, refuses publishes at once, then resubscribes and tells listeners to resync", async () => {
    const one = instance();
    const two = instance();
    const got: BusEvent[] = [];
    await two.subscribe(ROOM_A, (e) => got.push(e)).ready;
    await one.publish(slice(ROOM_A, 1));
    await vi.waitFor(() => expect(got).toHaveLength(1));

    await redis.stop();
    await vi.waitFor(() => {
      expect(two.healthy).toBe(false);
      expect(got.some((e) => e.type === "realtime" && !e.ok)).toBe(true);
    });
    const t0 = performance.now();
    await expect(one.publish(slice(ROOM_A, 2))).rejects.toBeInstanceOf(RealtimeUnavailable);
    // Nothing queued for later: the stroke slice is refused, not delayed.
    expect(performance.now() - t0).toBeLessThan(1_000);

    await redis.start();
    await vi.waitFor(
      () => {
        expect(one.healthy).toBe(true);
        expect(two.healthy).toBe(true);
        expect(got.some((e) => e.type === "realtime" && e.ok)).toBe(true);
        expect(got.some((e) => e.type === "resync")).toBe(true);
      },
      { timeout: 15_000 },
    );
    // The subscription came back by itself.
    await one.publish(slice(ROOM_A, 3));
    await vi.waitFor(() => expect(got.some((e) => e.type === "live" && e.seq === 3)).toBe(true));
    expect(got.some((e) => e.type === "live" && e.seq === 2)).toBe(false);
  }, 30_000);
});

describe("presence in Redis", () => {
  it("retries a failed leave and leaves a second connection of the same user online", async () => {
    const one = instance();
    const user = "4".repeat(24);
    const a = await joinPresence(ROOM_A, user, one);
    const b = await joinPresence(ROOM_A, user, one);
    vi.spyOn(one.transport, "command").mockRejectedValueOnce(new Error("temporary disconnect"));
    await expect(a.leave()).rejects.toThrow("temporary disconnect");
    await Promise.all([a.leave(), a.leave()]);
    expect(await onlineKeys(ROOM_A, one)).toEqual([b.key]);
    await a.beat(); // a closed handle cannot reappear
    expect(await onlineKeys(ROOM_A, one)).toEqual([b.key]);
    await b.leave();
    vi.restoreAllMocks();
  });

  it("retries offline announcement after removal without removing a new connection", async () => {
    const one = instance();
    const a = await joinPresence(ROOM_B, "5".repeat(24), one);
    vi.spyOn(one, "publish").mockRejectedValueOnce(new Error("publish interrupted"));
    await expect(a.leave()).rejects.toThrow("publish interrupted");
    const b = await joinPresence(ROOM_B, "5".repeat(24), one);
    await a.leave();
    expect(await onlineKeys(ROOM_B, one)).toEqual([b.key]);
    await b.leave();
    vi.restoreAllMocks();
  });

  it("joins, lists and leaves across instances, announcing each once", async () => {
    const one = instance();
    const two = instance();
    const got: BusEvent[] = [];
    await two.subscribe(ROOM_A, (e) => got.push(e)).ready;
    const ada = await joinPresence(ROOM_A, "1".repeat(24), one);
    const bo = await joinPresence(ROOM_A, "2".repeat(24), two);
    expect((await onlineKeys(ROOM_A, two)).sort()).toEqual([ada.key, bo.key].sort());
    await ada.leave();
    await ada.leave();
    expect(await onlineKeys(ROOM_A, one)).toEqual([bo.key]);
    await vi.waitFor(() => {
      const p = got.filter((e) => e.type === "presence");
      expect(p.map((e) => [(e as { key: string }).key, (e as { online: boolean }).online])).toEqual(
        [
          [ada.key, true],
          [bo.key, true],
          [ada.key, false],
        ],
      );
    });
    await bo.leave();
  });

  it("a connection whose instance died is swept once, even by two instances at once", async () => {
    const one = instance();
    const two = instance();
    const got: BusEvent[] = [];
    await two.subscribe(ROOM_B, (e) => got.push(e)).ready;
    const ghost = await joinPresence(ROOM_B, "3".repeat(24), one);
    // Its instance stopped renewing: the entry is past its time.
    await one.transport.command(["ZADD", `${PREFIX}room:${ROOM_B}:presence`, "1", ghost.key]);
    expect(await onlineKeys(ROOM_B, one)).toEqual([]);
    await Promise.all([sweepPresence(ROOM_B, one), sweepPresence(ROOM_B, two)]);
    await vi.waitFor(() =>
      expect(got.filter((e) => e.type === "presence" && !e.online)).toHaveLength(1),
    );
    await new Promise((r) => setTimeout(r, 100));
    expect(got.filter((e) => e.type === "presence" && !e.online)).toHaveLength(1);
  });
});
