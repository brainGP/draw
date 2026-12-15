import { createClient } from "@redis/client";

/**
 * Two Redis connections for one realtime instance: commands, and a subscriber. TLS comes
 * from the rediss:// URL (enforced in config). Nothing is queued while Redis is away:
 * callers see the failure at once. Errors are logged by name and code only, never with
 * the URL.
 */
type Client = ReturnType<typeof newClient>;
const newClient = (opts: Parameters<typeof createClient>[0]) => createClient(opts);

export type Redis = {
  cmd: Client;
  sub: Client;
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

export async function connectRedis(url: string): Promise<Redis> {
  const opts = {
    url,
    disableOfflineQueue: true,
    pingInterval: 20_000,
    socket: {
      connectTimeout: 5_000,
      reconnectStrategy: (n: number) => Math.min(10_000, 100 * 2 ** n) * (0.5 + Math.random() / 2),
    },
  };
  const cmd = newClient(opts);
  const sub = cmd.duplicate();
  for (const [name, c] of [
    ["cmd", cmd],
    ["sub", sub],
  ] as const) {
    // One line when a connection goes down and one when it's back, not one per retry.
    let down = false;
    c.on("error", (e) => {
      if (down) return;
      down = true;
      log("warn", "redis connection lost", { conn: name, ...errInfo(e) });
    });
    c.on("ready", () => {
      if (!down) return;
      down = false;
      log("info", "redis connection back", { conn: name });
    });
  }
  await Promise.all([cmd.connect(), sub.connect()]);
  return {
    cmd,
    sub,
    healthy: () => cmd.isReady && sub.isReady,
    async close() {
      await Promise.allSettled([cmd.close(), sub.close()]);
    },
  };
}
