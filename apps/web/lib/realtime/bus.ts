import "server-only";
import { randomUUID } from "node:crypto";
import { DEFAULT_REDIS_PREFIX, realtimeConfig } from "./config";
import { createTransport, RealtimeUnavailable, type Transport } from "./transport";

/**
 * Ephemeral room events between server instances, over Redis Pub/Sub.
 *
 * One channel per room, `<prefix>room:<roomId>:events`. An instance subscribes to a room's
 * channel while at least one of its connections is in that room and unsubscribes when the
 * last one leaves, so it only ever hears rooms it serves. A message is serialised once by
 * the sender and parsed once per receiving instance; every connection on that instance
 * gets the same object (and the SSE route encodes it once for all of them).
 *
 * Pub/Sub is at-most-once: a message published while an instance is disconnected is lost
 * to it. That is fine for what goes here (a stroke in progress, someone coming or going);
 * after a reconnect every listener gets `resync` and fetches durable state from MongoDB.
 */
export type LiveStyle = { color: number; size: number; opacity: number; erase: boolean };

export type BusEvent =
  | {
      type: "live";
      roomId: string;
      projectId: string;
      epoch?: number;
      userId: string;
      strokeId: string;
      seq: number;
      pts: number[];
      style: LiveStyle;
      done: boolean;
      /** The stroke was discarded: its preview goes now (never saved). */
      cancel?: true;
    }
  | { type: "presence"; roomId: string; userId: string; key: string; online: boolean }
  /** Redis went away (false) or came back (true). */
  | { type: "realtime"; roomId: string; ok: boolean }
  /** Events may have been missed: fetch durable state again. */
  | { type: "resync"; roomId: string };

type Publishable = Extract<BusEvent, { type: "live" | "presence" }>;
type Listener = (e: BusEvent) => void;

/** On the wire: version, sending instance, its sequence number, type, data (no room id). */
type Wire = { v: 1; src: string; n: number; t: Publishable["type"]; d: Record<string, unknown> };

const ROOM_ID = /^[a-f0-9]{24}$/;

export class RoomBus {
  /** This instance, for logs and duplicate detection. */
  readonly instanceId = randomUUID().slice(0, 8);
  private readonly listeners = new Map<string, Set<Listener>>();
  /** Subscribe/unsubscribe in flight per room, so they run in order. */
  private readonly pending = new Map<string, Promise<void>>();
  private seq = 0;
  /** Highest sequence seen per sending instance: a repeated message is dropped. */
  private readonly lastSeen = new Map<string, number>();
  /** Start of every key and channel name (REDIS_PREFIX). */
  readonly prefix: string;
  readonly stats = { published: 0, received: 0, delivered: 0, dropped: 0, duplicates: 0 };

  constructor(
    readonly transport: Transport,
    prefix = DEFAULT_REDIS_PREFIX,
  ) {
    this.prefix = prefix;
    transport.onHealth((ok) => {
      for (const roomId of this.listeners.keys()) {
        this.emit(roomId, { type: "realtime", roomId, ok });
        // Back: whatever happened meanwhile is fetched again.
        if (ok) this.emit(roomId, { type: "resync", roomId });
      }
    });
  }

  get healthy() {
    return this.transport.healthy;
  }

  channel(roomId: string) {
    if (!ROOM_ID.test(roomId)) throw new Error("Invalid room id");
    return `${this.prefix}room:${roomId}:events`;
  }

  /** Rooms this instance is subscribed to (for metrics). */
  get rooms() {
    return this.listeners.size;
  }

  /**
   * Listens to one room. `ready` resolves true once the subscription is active (anything
   * published from then on arrives), false if Redis is unavailable.
   */
  subscribe(roomId: string, listener: Listener): { ready: Promise<boolean>; close: () => void } {
    const channel = this.channel(roomId);
    let set = this.listeners.get(roomId);
    const first = !set;
    if (!set) this.listeners.set(roomId, (set = new Set()));
    set.add(listener);
    const ready = first
      ? this.queue(roomId, () =>
          this.transport.subscribe(channel, (m) => this.receive(roomId, m)),
        ).then(
          () => this.transport.healthy,
          () => false,
        )
      : (this.pending.get(roomId) ?? Promise.resolve()).then(
          () => this.transport.healthy,
          () => false,
        );
    let closed = false;
    return {
      ready,
      close: () => {
        if (closed) return;
        closed = true;
        set.delete(listener);
        if (set.size > 0 || this.listeners.get(roomId) !== set) return;
        this.listeners.delete(roomId);
        void this.queue(roomId, async () => {
          // Someone joined again meanwhile: stay subscribed.
          if (!this.listeners.has(roomId)) await this.transport.unsubscribe(channel);
        }).catch(() => {});
      },
    };
  }

  private queue(roomId: string, task: () => Promise<void>): Promise<void> {
    const prev = this.pending.get(roomId) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(task);
    this.pending.set(roomId, next);
    void next
      .catch(() => {})
      .finally(() => {
        if (this.pending.get(roomId) === next) this.pending.delete(roomId);
      });
    return next;
  }

  /** Sends to everyone in the room on every instance. Throws RealtimeUnavailable when down. */
  async publish(event: Publishable): Promise<void> {
    const { type, roomId, ...data } = event;
    const wire: Wire = { v: 1, src: this.instanceId, n: ++this.seq, t: type, d: data };
    await this.transport.publish(this.channel(roomId), JSON.stringify(wire));
    this.stats.published++;
  }

  private receive(roomId: string, message: string) {
    this.stats.received++;
    let wire: Wire;
    try {
      wire = JSON.parse(message) as Wire;
    } catch {
      this.stats.dropped++;
      return;
    }
    if (wire?.v !== 1 || typeof wire.src !== "string" || typeof wire.n !== "number") {
      this.stats.dropped++;
      return;
    }
    // Pub/Sub delivers each message once per subscription; this guards against a doubled
    // subscription or a replayed message all the same.
    const last = this.lastSeen.get(wire.src) ?? 0;
    if (wire.n <= last) {
      this.stats.duplicates++;
      return;
    }
    this.lastSeen.set(wire.src, wire.n);
    if (this.lastSeen.size > 10_000) this.lastSeen.delete(this.lastSeen.keys().next().value!);
    // The room comes from the channel this instance subscribed to, never from the message.
    const e = parse(roomId, wire);
    if (!e) {
      this.stats.dropped++;
      return;
    }
    this.emit(roomId, e);
  }

  private emit(roomId: string, e: BusEvent) {
    const set = this.listeners.get(roomId);
    if (!set) return;
    for (const l of [...set]) {
      try {
        l(e);
        this.stats.delivered++;
      } catch {
        /* one bad connection must not stop the others */
      }
    }
  }

  async close() {
    this.listeners.clear();
    await this.transport.close();
  }
}

const num = (v: unknown) => typeof v === "number" && Number.isFinite(v);
const str = (v: unknown, max = 64) => typeof v === "string" && v.length > 0 && v.length <= max;

/** Messages come from our own servers, but a malformed one is dropped, not passed on. */
function parse(roomId: string, w: Wire): BusEvent | null {
  const d = w.d;
  if (w.t === "live") {
    const style = d.style as Record<string, unknown> | undefined;
    const pts = d.pts;
    if (
      !str(d.projectId) ||
      (d.epoch !== undefined && (!Number.isSafeInteger(d.epoch) || (d.epoch as number) < 0)) ||
      !str(d.userId) ||
      !str(d.strokeId) ||
      !num(d.seq) ||
      !Array.isArray(pts) ||
      pts.length > 1800 ||
      !pts.every(num) ||
      !style ||
      !num(style.color) ||
      !num(style.size) ||
      !num(style.opacity)
    )
      return null;
    return {
      type: "live",
      roomId,
      projectId: d.projectId as string,
      ...(d.epoch === undefined ? {} : { epoch: d.epoch as number }),
      userId: d.userId as string,
      strokeId: d.strokeId as string,
      seq: d.seq as number,
      pts: pts as number[],
      style: {
        color: style.color as number,
        size: style.size as number,
        opacity: style.opacity as number,
        erase: !!style.erase,
      },
      done: !!d.done,
      ...(d.cancel === true ? { cancel: true as const } : {}),
    };
  }
  if (w.t === "presence") {
    if (!str(d.userId) || !str(d.key, 120) || typeof d.online !== "boolean") return null;
    return {
      type: "presence",
      roomId,
      userId: d.userId as string,
      key: d.key as string,
      online: d.online,
    };
  }
  return null;
}

export { RealtimeUnavailable };

const g = globalThis as typeof globalThis & { __dtRoomBus?: RoomBus };
/** The instance's bus (kept across hot reloads in development). Created on first use. */
export function roomBus(): RoomBus {
  if (!g.__dtRoomBus) {
    const cfg = realtimeConfig();
    g.__dtRoomBus = new RoomBus(createTransport(cfg), cfg.prefix);
  }
  return g.__dtRoomBus;
}
