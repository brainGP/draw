import "server-only";

/**
 * Realtime (Redis) settings, checked on their own, apart from `serverEnv()`: a bad Redis
 * setting turns live strokes and presence off (rooms say they're reconnecting) and is
 * logged, but it never breaks the MongoDB-backed routes (rooms, canvases, games), which
 * don't need Redis.
 *
 * - `REDIS_URL` `rediss://…` (TLS), or `redis://` to this machine only. Unset: in-process
 *   (`memory:`) in development and tests; off in production.
 * - `REDIS_URL=memory:` is for development and tests only. In production it would split a
 *   room across server instances without saying so, so there it is refused (off).
 * - `REDIS_PREFIX` letters, digits, _ or - ending in a colon (default `dt:`).
 *
 * Problems name the variable and the rule, never the value (a URL holds a token).
 */
export type RealtimeConfig =
  | { mode: "redis"; url: string; prefix: string }
  | { mode: "memory"; prefix: string }
  | { mode: "off"; prefix: string; reason: "missing" | "invalid"; problems: string[] };

export const DEFAULT_REDIS_PREFIX = "dt:";
const PREFIX = /^[A-Za-z0-9_-]{1,32}:$/;

function isLocalHost(host: string): boolean {
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1";
}

function checkUrl(url: string): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return "REDIS_URL is not a valid URL";
  }
  if (!u.hostname) return "REDIS_URL has no host";
  if (u.protocol === "rediss:") return null;
  if (u.protocol === "redis:")
    return isLocalHost(u.hostname)
      ? null
      : "REDIS_URL must use TLS (rediss://) for a host other than this machine";
  return "REDIS_URL must start with rediss:// (or redis:// to this machine)";
}

export function realtimeConfig(
  env: Record<string, string | undefined> = process.env,
): RealtimeConfig {
  const production = env.NODE_ENV === "production";
  const problems: string[] = [];

  const rawPrefix = env.REDIS_PREFIX;
  const prefixOk = rawPrefix === undefined || rawPrefix === "" || PREFIX.test(rawPrefix);
  if (!prefixOk) problems.push("REDIS_PREFIX must be letters, digits, _ or - ending in a colon");
  const prefix = prefixOk && rawPrefix ? rawPrefix : DEFAULT_REDIS_PREFIX;

  const url = env.REDIS_URL?.trim() ?? "";
  if (url === "") {
    if (problems.length) return { mode: "off", prefix, reason: "invalid", problems };
    return production
      ? { mode: "off", prefix, reason: "missing", problems: ["REDIS_URL is not set"] }
      : { mode: "memory", prefix };
  }
  if (url === "memory:") {
    if (production)
      problems.push("REDIS_URL=memory: is for development and tests only, not production");
    if (problems.length) return { mode: "off", prefix, reason: "invalid", problems };
    return { mode: "memory", prefix };
  }
  const urlProblem = checkUrl(url);
  if (urlProblem) problems.push(urlProblem);
  if (problems.length) return { mode: "off", prefix, reason: "invalid", problems };
  return { mode: "redis", url, prefix };
}
