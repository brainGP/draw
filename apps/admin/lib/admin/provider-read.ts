import "server-only";
import { createHash } from "node:crypto";

// Operational bounds for small admin responses, not measured production F6 budgets.
const MAX_BYTES = 512 * 1024;
const CACHE_MS = 30_000;
const cache = new Map<string, { until: number; promise: Promise<unknown> }>();
const HOSTS = new Set([
  "api.paddle.com",
  "sandbox-api.paddle.com",
  "api.machines.dev",
  "api.upstash.com",
]);

export class ProviderReadError extends Error {
  constructor(readonly kind: "access" | "unavailable" | "invalid") {
    super("Provider observation unavailable");
  }
}

/** Fixed provider origins only. No response/error bodies or credentials leave this module. */
export async function providerRead(url: URL, authorization: string): Promise<unknown> {
  if (
    url.protocol !== "https:" ||
    !HOSTS.has(url.hostname) ||
    url.port ||
    url.username ||
    url.password
  )
    throw new ProviderReadError("invalid");
  const key = createHash("sha256")
    .update(url.href)
    .update("\0")
    .update(authorization)
    .digest("hex");
  const existing = cache.get(key);
  if (existing && existing.until > Date.now()) return existing.promise;
  for (const [key, entry] of cache) if (entry.until <= Date.now()) cache.delete(key);
  if (cache.size >= 64) cache.delete(cache.keys().next().value!);
  const promise = read(url, authorization);
  cache.set(key, { until: Date.now() + CACHE_MS, promise });
  return promise;
}

async function read(url: URL, authorization: string): Promise<unknown> {
  try {
    const response = await fetch(url, {
      method: "GET",
      headers: {
        Authorization: authorization,
        Accept: "application/json",
        ...(url.hostname.endsWith("paddle.com") ? { "Paddle-Version": "1" } : {}),
      },
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new ProviderReadError([401, 403].includes(response.status) ? "access" : "unavailable");
    }
    const declared = response.headers.get("content-length");
    if (declared && (!/^\d+$/.test(declared) || Number(declared) > MAX_BYTES)) {
      await response.body?.cancel();
      throw new ProviderReadError("invalid");
    }
    if (!response.body) throw new ProviderReadError("invalid");
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_BYTES) throw new ProviderReadError("invalid");
        chunks.push(value);
      }
    } catch (error) {
      await reader.cancel().catch(() => {});
      throw error;
    } finally {
      reader.releaseLock();
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch (error) {
    if (error instanceof ProviderReadError) throw error;
    throw new ProviderReadError("unavailable");
  }
}

export function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
export function short(value: unknown): string {
  return typeof value === "string" && value.length > 0 && value.length <= 120
    ? value
    : "Not reported";
}
export function observationFailure(error: unknown): string {
  return error instanceof ProviderReadError && error.kind === "access"
    ? "Provider access denied. Check the dedicated monitoring credential and read permissions."
    : "Provider observation unavailable. Stored artwork, billing and infrastructure were not changed.";
}
