import { createClient } from "@redis/client";

/**
 * The Redis connection of one realtime instance (commands: owner keys, tickets, presence
 * reads, publishing; it subscribes to nothing). TLS comes from the rediss:// URL (enforced
 * in config). Nothing is queued while Redis is away: callers see the failure at once.
 * Errors are logged by name and code only, never with the URL.
 */
type Client = ReturnType<typeof newClient>;
const newClient = (opts: Parameters<typeof createClient>[0]) => createClient(opts);

export type Redis = {
  cmd: Client;
  /** Settles when the first connection is up (at once for one already connected). */
  ready: Promise<void>;
  healthy(): boolean;
  close(): Promise<void>;
};

export function errInfo(e: unknown) {
  const err = e as { name?: string; code?: string };
  return { name: err?.name ?? "Error", code: err?.code };
}

export function log(level: "info" | "warn" | "error", msg: string, extra: object = {}) {
  const line = JSON.stringify({ t: new Date().toISOString(), level, msg, ...extra });
  if (level === "error") console.error(line);
  else console.log(line);
}

/**
 * Starts connecting and returns at once, so the server can listen meanwhile (a woken Fly
 * machine takes connections sooner); `ready` settles when Redis is up.
 */
export function createRedis(url: string): Redis {
  const started = performance.now();
  const cmd = newClient({
    url,
    disableOfflineQueue: true,
    pingInterval: 20_000,
    socket: {
      connectTimeout: 5_000,
      reconnectStrategy: (n: number) => Math.min(10_000, 100 * 2 ** n) * (0.5 + Math.random() / 2),
    },
  });
  // One line when the connection goes down and one when it's back, not one per retry.
  let down = false;
  cmd.on("error", (e) => {
    if (down) return;
    down = true;
    log("warn", "redis connection lost", { conn: "cmd", ...errInfo(e) });
  });
  cmd.on("ready", () => {
    if (!down) return;
    down = false;
    log("info", "redis connection back", { conn: "cmd" });
  });
  const ready = cmd.connect().then(() => {
    log("info", "redis ready", { ms: Math.round(performance.now() - started) });
  });
  ready.catch(() => {}); // a failed first connect is logged by the error handler
  return {
    cmd,
    ready,
    healthy: () => cmd.isReady,
    async close() {
      await Promise.allSettled([cmd.close()]);
    },
  };
}

export async function connectRedis(url: string): Promise<Redis> {
  const r = createRedis(url);
  await r.ready;
  return r;
}
