import type { z } from "zod";
import "@/lib/zod-browser";
import { ApiError, isApiErrorBody } from "@/lib/api/errors";

export type ApiFetchOptions<S extends z.ZodType> = {
  schema: S;
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  signal?: AbortSignal;
  /** Max retries for retryable failures. GET defaults to 3; idempotent mutations to 2; others never retry. */
  retries?: number;
  /** Mutations retry only when an idempotency key is supplied. */
  idempotencyKey?: string;
  /** Injected for tests. */
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
};

const RETRYABLE_STATUS = new Set([429, 502, 503, 504]);
const BASE_DELAY_MS = 250;
const MAX_DELAY_MS = 4_000;

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Exponential backoff with full jitter; honours Retry-After (seconds) when present. */
export function retryDelay(attempt: number, retryAfterHeader?: string | null): number {
  const retryAfter = retryAfterHeader ? Number(retryAfterHeader) : NaN;
  if (Number.isFinite(retryAfter) && retryAfter >= 0) return Math.min(retryAfter * 1000, 30_000);
  const cap = Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** attempt);
  return Math.round(cap / 2 + (Math.random() * cap) / 2);
}

/**
 * Typed fetch for our own API: same-origin cookies, JSON in/out, zod-validated
 * responses, typed `ApiError`s, and bounded retries only where it is safe:
 * network errors and 429/502/503/504; never other 4xx; mutations only with an
 * idempotency key. A 401 is surfaced as `ApiError{code:'UNAUTHORIZED'}` so callers
 * (e.g. a query-client handler) can redirect to /login.
 */
export async function apiFetch<S extends z.ZodType>(
  path: string,
  opts: ApiFetchOptions<S>,
): Promise<z.infer<S>> {
  const method = opts.method ?? "GET";
  const fetchImpl = opts.fetchImpl ?? fetch;
  const sleep = opts.sleep ?? defaultSleep;
  const canRetry = method === "GET" || Boolean(opts.idempotencyKey);
  const maxRetries = canRetry ? (opts.retries ?? (method === "GET" ? 3 : 2)) : 0;

  const headers: Record<string, string> = { Accept: "application/json" };
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  if (opts.idempotencyKey) headers["Idempotency-Key"] = opts.idempotencyKey;

  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await fetchImpl(path, {
        method,
        headers,
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
        credentials: "same-origin",
        signal: opts.signal,
      });
    } catch (err) {
      if (opts.signal?.aborted) throw new ApiError(0, "ABORTED", "Request was cancelled");
      if (attempt < maxRetries) {
        await sleep(retryDelay(attempt));
        continue;
      }
      throw new ApiError(0, "NETWORK", "Network error. Check your connection.", String(err));
    }

    if (!res.ok) {
      if (RETRYABLE_STATUS.has(res.status) && attempt < maxRetries) {
        await sleep(retryDelay(attempt, res.headers.get("retry-after")));
        continue;
      }
      const payload: unknown = await res.json().catch(() => null);
      if (isApiErrorBody(payload)) {
        throw new ApiError(
          res.status,
          payload.error.code,
          payload.error.message,
          payload.error.details,
        );
      }
      throw new ApiError(res.status, "INTERNAL", `Request failed (${res.status})`);
    }

    const data: unknown = res.status === 204 ? null : await res.json().catch(() => undefined);
    const parsed = opts.schema.safeParse(data);
    if (!parsed.success) {
      throw new ApiError(res.status, "BAD_RESPONSE", "Unexpected response from server");
    }
    return parsed.data;
  }
}
