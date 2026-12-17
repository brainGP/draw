/**
 * Settings from the environment, checked at start. Errors name the variable, never its value.
 */
export type Config = {
  port: number;
  redisUrl: string;
  redisPrefix: string;
  ticketSecret: string;
  /** Browser origins allowed to connect (the Next.js app), e.g. https://canvastogether.com. */
  allowedOrigins: Set<string>;
  /** Fly sets these; locally they're absent and routing is off. */
  machineId: string;
  onFly: boolean;
  /** Spike knob: the status sent with fly-replay on a WebSocket upgrade. */
  replayStatus: number;
  /**
   * Stop the process after this long with no socket open (0: never). On Fly the machine
   * then stops (restart policy on-failure) and Fly's proxy starts it again on the next
   * connection: you pay for machines only while someone is in a room.
   */
  idleStopMs: number;
};

function isLocal(url: string) {
  try {
    const h = new URL(url).hostname;
    return h === "localhost" || h === "127.0.0.1" || h === "::1" || h === "[::1]";
  } catch {
    return false;
  }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const problems: string[] = [];
  const redisUrl = env.REDIS_URL ?? "";
  if (!/^rediss?:\/\//.test(redisUrl)) problems.push("REDIS_URL must start with rediss://");
  else if (redisUrl.startsWith("redis://") && !isLocal(redisUrl))
    problems.push("REDIS_URL must use TLS (rediss://) for a host other than this machine");
  const redisPrefix = env.REDIS_PREFIX ?? "dt:";
  if (!/^[A-Za-z0-9_-]{1,32}:$/.test(redisPrefix))
    problems.push("REDIS_PREFIX is letters, digits, _ or - ending in a colon");
  const ticketSecret = env.REALTIME_TICKET_SECRET ?? "";
  if (ticketSecret.length < 32)
    problems.push("REALTIME_TICKET_SECRET must be at least 32 characters");
  const origins = (env.ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (origins.length === 0) problems.push("ALLOWED_ORIGINS is not set");
  for (const o of origins) {
    try {
      const u = new URL(o);
      if (u.origin !== o) problems.push(`ALLOWED_ORIGINS entry is not a bare origin: ${u.origin}`);
      if (u.protocol !== "https:" && !isLocal(o))
        problems.push("ALLOWED_ORIGINS must be https:// (except this machine)");
    } catch {
      problems.push("ALLOWED_ORIGINS has an entry that isn't a URL");
    }
  }
  const port = Number(env.PORT ?? 8080);
  if (!Number.isInteger(port) || port < 1 || port > 65535) problems.push("PORT is not a port");
  const idleStopMs = Number(env.IDLE_STOP_MS ?? 0);
  if (!Number.isInteger(idleStopMs) || idleStopMs < 0 || (idleStopMs > 0 && idleStopMs < 10_000))
    problems.push("IDLE_STOP_MS is 0 (never) or at least 10000 ms");
  if (problems.length) throw new Error(`Invalid realtime environment:\n  ${problems.join("\n  ")}`);
  return {
    port,
    redisUrl,
    redisPrefix,
    ticketSecret,
    allowedOrigins: new Set(origins),
    machineId: env.FLY_MACHINE_ID ?? `local-${process.pid}`,
    onFly: !!env.FLY_MACHINE_ID,
    replayStatus: Number(env.REPLAY_STATUS ?? 307),
    idleStopMs,
  };
}
