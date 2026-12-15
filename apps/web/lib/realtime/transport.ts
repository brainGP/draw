import "server-only";
import { EventEmitter } from "node:events";
import { createClient } from "@redis/client";
import { realtimeConfig, type RealtimeConfig } from "./config";

/**
 * The connection to Redis that carries ephemeral room traffic between server instances
 * (live strokes, presence). Two flavours with one interface:
 *
 * - `RedisTransport`: Upstash (or any Redis) over TCP/TLS. One command connection and one
 *   subscriber connection per instance, whatever the number of rooms.
 * - `MemoryTransport`: this process only, for development and tests without Redis.
 *
 * Nothing durable goes through here: MongoDB stays the source of truth.
 */
export interface Transport {
  readonly kind: "redis" | "memory" | "off";
  /** Connected and subscribed: publishes are being delivered. */
  readonly healthy: boolean;
  /** Fires on every change of `healthy`. */
  onHealth(cb: (healthy: boolean) => void): () => void;
  /** Rejects (fast) when Redis is unreachable: nothing is queued for later. */
  publish(channel: string, message: string): Promise<void>;
  /** Resolves once the subscription is active on the server. */
  subscribe(channel: string, onMessage: (message: string) => void): Promise<void>;
  unsubscribe(channel: string): Promise<void>;
  /** Runs a command on the command connection (presence, rate limits, caches). */
  command(args: string[]): Promise<unknown>;
  /** Removes and returns, atomically, the members of a sorted set scored at most `max`. */
  takeExpired(key: string, max: number): Promise<string[]>;
  close(): Promise<void>;
}

export class RealtimeUnavailable extends Error {
  constructor(message = "Realtime service unavailable") {
    super(message);
    this.name = "RealtimeUnavailable";
  }
}

/** Structured log line, never with the URL or token. */
function log(level: "info" | "warn" | "error", msg: string, extra: Record<string, unknown> = {}) {
  const line = JSON.stringify({ level, scope: "realtime", msg, ...extra });
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.info(line);
}

/** What a Redis error may say in a log: its name and code, never its text (it can hold a host). */
function errInfo(err: unknown) {
  const e = err as { name?: string; code?: string };
  return { err: e?.name ?? "Error", code: e?.code };
}

const TAKE_EXPIRED = `local gone = redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', ARGV[1], 'LIMIT', 0, 200)
if #gone > 0 then redis.call('ZREM', KEYS[1], unpack(gone)) end
return gone`;

/** Back off 0.1 s, 0.2 s … 10 s, with jitter so instances don't reconnect in step. */
function reconnectDelay(retries: number) {
  const base = Math.min(10_000, 100 * 2 ** Math.min(retries, 7));
  return Math.round(base / 2 + Math.random() * (base / 2));
}

export class RedisTransport implements Transport {
  readonly kind = "redis" as const;
  private readonly cmd;
  private readonly sub;
  private readonly healthL = new Set<(h: boolean) => void>();
  private lastHealth = false;
  private everHealthy = false;
  private connecting: Promise<void> | null = null;

  constructor(url: string) {
    const options = {
      url,
      // A publish while Redis is away fails at once instead of piling up for later.
      disableOfflineQueue: true,
      // Upstash closes idle connections; a ping keeps them open and finds dead ones.
      pingInterval: 20_000,
      socket: { connectTimeout: 5_000, reconnectStrategy: reconnectDelay },
    };
    this.cmd = createClient(options);
    this.sub = this.cmd.duplicate();
    for (const [name, client] of [
      ["command", this.cmd],
      ["subscriber", this.sub],
    ] as const) {
      client.on("error", (err) =>
        log("warn", "redis connection error", { conn: name, ...errInfo(err) }),
      );
      client.on("ready", () => {
        log("info", "redis ready", { conn: name });
        this.checkHealth();
      });
      client.on("end", () => this.checkHealth());
      client.on("reconnecting", () => this.checkHealth());
    }
  }

  get healthy() {
    return this.cmd.isReady && this.sub.isReady;
  }

  private checkHealth() {
    // Events fire before isReady flips: look again once they settle.
    queueMicrotask(() => {
      const h = this.healthy;
      if (h === this.lastHealth) return;
      this.lastHealth = h;
      // The first connection isn't news; only a loss, and the recovery after it, are.
      if (h && !this.everHealthy) {
        this.everHealthy = true;
        return;
      }
      if (!h) log("warn", "redis unavailable: live strokes and presence paused");
      for (const cb of [...this.healthL]) cb(h);
    });
  }

  onHealth(cb: (healthy: boolean) => void) {
    this.healthL.add(cb);
    return () => void this.healthL.delete(cb);
  }

  /** Connects both connections once; later calls wait for the same attempt. */
  ready(): Promise<void> {
    if (this.cmd.isReady && this.sub.isReady) return Promise.resolve();
    if (this.connecting) return this.connecting;
    // Open but not ready: the connection dropped and is reconnecting. Don't wait for it.
    if (this.cmd.isOpen || this.sub.isOpen) return Promise.reject(new RealtimeUnavailable());
    this.connecting ??= Promise.all([
      this.cmd.isOpen ? null : this.cmd.connect(),
      this.sub.isOpen ? null : this.sub.connect(),
    ])
      .then(() => this.checkHealth())
      .catch((err) => {
        log("error", "redis connect failed", errInfo(err));
        throw new RealtimeUnavailable();
      })
      .finally(() => {
        this.connecting = null;
      });
    return this.connecting;
  }

  async publish(channel: string, message: string) {
    await this.ready();
    try {
      await this.cmd.publish(channel, message);
    } catch {
      throw new RealtimeUnavailable();
    }
  }

  async subscribe(channel: string, onMessage: (message: string) => void) {
    await this.ready();
    // The client re-subscribes by itself after a reconnect.
    await this.sub.subscribe(channel, (message: string) => onMessage(message));
  }

  async unsubscribe(channel: string) {
    if (!this.sub.isOpen) return;
    await this.sub.unsubscribe(channel).catch(() => {});
  }

  async command(args: string[]): Promise<unknown> {
    await this.ready();
    try {
      return await this.cmd.sendCommand(args);
    } catch (err) {
      if ((err as Error)?.name === "ErrorReply") throw err;
      throw new RealtimeUnavailable();
    }
  }

  async takeExpired(key: string, max: number) {
    // One script: two instances sweeping at once never both report the same member.
    const gone = await this.command(["EVAL", TAKE_EXPIRED, "1", key, String(max)]);
    return (gone as string[]) ?? [];
  }

  async close() {
    await Promise.allSettled([this.cmd.close(), this.sub.close()]);
  }
}

/** One process, no network: development and tests. Same serialisation path as Redis. */
export class MemoryTransport implements Transport {
  readonly kind = "memory" as const;
  readonly healthy = true;
  private readonly bus = new EventEmitter().setMaxListeners(0);
  private readonly listeners = new Map<string, (m: string) => void>();
  private readonly data = new Map<string, Map<string, number>>();

  onHealth() {
    return () => {};
  }
  async publish(channel: string, message: string) {
    queueMicrotask(() => this.bus.emit(channel, message));
  }
  async subscribe(channel: string, onMessage: (message: string) => void) {
    const prev = this.listeners.get(channel);
    if (prev) this.bus.off(channel, prev);
    this.listeners.set(channel, onMessage);
    this.bus.on(channel, onMessage);
  }
  async unsubscribe(channel: string) {
    const l = this.listeners.get(channel);
    if (l) this.bus.off(channel, l);
    this.listeners.delete(channel);
  }
  /** The few sorted-set commands presence uses, nothing else. */
  async command(args: string[]): Promise<unknown> {
    const [cmd, key, ...rest] = args;
    const set = this.data.get(key) ?? new Map<string, number>();
    this.data.set(key, set);
    switch (cmd.toUpperCase()) {
      case "ZADD": {
        const xx = rest[0] === "XX";
        const [score, member] = xx ? rest.slice(1) : rest;
        if (xx && !set.has(member)) return 0;
        const added = set.has(member) ? 0 : 1;
        set.set(member, Number(score));
        return added;
      }
      case "ZREM":
        return rest.reduce((n, m) => n + (set.delete(m) ? 1 : 0), 0);
      case "ZRANGEBYSCORE": {
        const lo = rest[0] === "-inf" ? -Infinity : Number(rest[0]);
        const hi = rest[1] === "+inf" ? Infinity : Number(rest[1]);
        return [...set].filter(([, s]) => s >= lo && s <= hi).map(([m]) => m);
      }
      case "PEXPIRE":
        return 1;
      default:
        throw new Error(`MemoryTransport: unsupported command ${cmd}`);
    }
  }
  async takeExpired(key: string, max: number) {
    const gone = (await this.command(["ZRANGEBYSCORE", key, "-inf", String(max)])) as string[];
    if (gone.length) await this.command(["ZREM", key, ...gone]);
    return gone;
  }
  async close() {
    this.bus.removeAllListeners();
  }
}

const OFF = "Realtime is off: REDIS_URL is missing or invalid";

/** Realtime switched off (no usable REDIS_URL in production): nothing is delivered, and it says so. */
export class OffTransport implements Transport {
  readonly kind = "off" as const;
  readonly healthy = false;
  onHealth() {
    return () => {};
  }
  async publish(): Promise<void> {
    throw new RealtimeUnavailable(OFF);
  }
  async subscribe() {}
  async unsubscribe() {}
  async command(): Promise<unknown> {
    throw new RealtimeUnavailable(OFF);
  }
  async takeExpired(): Promise<string[]> {
    throw new RealtimeUnavailable(OFF);
  }
  async close() {}
}

/**
 * The transport for this process's realtime settings. A missing or invalid setting gives the
 * off transport and one error line naming the problem (never the value): rooms show
 * "reconnecting", and everything stored in MongoDB keeps working.
 */
export function createTransport(cfg: RealtimeConfig = realtimeConfig()): Transport {
  if (cfg.mode === "redis") return new RedisTransport(cfg.url);
  if (cfg.mode === "memory") return new MemoryTransport();
  log("error", "realtime is off: live strokes and presence are unavailable", {
    reason: cfg.reason,
    problems: cfg.problems,
  });
  return new OffTransport();
}
