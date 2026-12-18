import "server-only";
import { ApiError } from "./errors";

/**
 * Fixed-window rate limiter kept in memory, per server instance.
 *
 * This is a guard against runaway clients (for example a thumbnail upload loop), not a
 * security boundary: on serverless hosts each instance counts separately, so the effective
 * limit is "limit × instances". A shared store (Redis) is needed for a strict global limit.
 */
type Window = { start: number; count: number };

export type RateLimiter = {
  /** Throws a 429 ApiError when `key` is over its limit. */
  check(key: string, now?: number): void;
  reset(): void;
};

export function createRateLimiter({
  limit,
  windowMs,
  maxKeys = 10_000,
}: {
  limit: number;
  windowMs: number;
  maxKeys?: number;
}): RateLimiter {
  const windows = new Map<string, Window>();
  return {
    check(key, now = Date.now()) {
      let w = windows.get(key);
      if (!w || now - w.start >= windowMs) {
        if (!w && windows.size >= maxKeys) {
          // Drop expired windows; if still full, drop the oldest entry (Map keeps insert order).
          for (const [k, v] of windows) if (now - v.start >= windowMs) windows.delete(k);
          if (windows.size >= maxKeys) windows.delete(windows.keys().next().value!);
        }
        w = { start: now, count: 0 };
        windows.set(key, w);
      }
      w.count++;
      if (w.count > limit) {
        const retryAfter = Math.max(1, Math.ceil((w.start + windowMs - now) / 1000));
        throw new ApiError(429, "RATE_LIMITED", "Too many requests, try again shortly", {
          retryAfterSeconds: retryAfter,
        });
      }
    },
    reset() {
      windows.clear();
    },
  };
}

/** Thumbnail uploads: the workspace uploads at most one every few seconds while drawing. */
export const thumbnailUploadLimiter = createRateLimiter({ limit: 30, windowMs: 60_000 });
/** Project create / duplicate. The 100-project quota is the real cap; this stops tight loops. */
export const projectCreateLimiter = createRateLimiter({ limit: 30, windowMs: 60_000 });

// Draw-together rooms. Generous for normal play; they stop runaway loops, not people.
export const roomCreateLimiter = createRateLimiter({ limit: 10, windowMs: 60_000 });
/** Joining by code: also slows down guessing codes. */
export const roomJoinLimiter = createRateLimiter({ limit: 20, windowMs: 60_000 });
export const roomActionLimiter = createRateLimiter({ limit: 60, windowMs: 60_000 });
/** Live stroke slices: about 8 a second while drawing. */
export const roomLiveLimiter = createRateLimiter({ limit: 220, windowMs: 10_000 });
// Realtime service: a socket ticket per (re)connect; draw grants renew every ~3 s while
// drawing in a relay or game, every ~20 s otherwise.
export const realtimeTicketLimiter = createRateLimiter({ limit: 30, windowMs: 60_000 });
export const liveGrantLimiter = createRateLimiter({ limit: 120, windowMs: 60_000 });
export const canvasUpdateLimiter = createRateLimiter({ limit: 900, windowMs: 60_000 });
export const canvasSyncLimiter = createRateLimiter({ limit: 120, windowMs: 60_000 });
/**
 * Canvas checkpoints and recovery exports, per user: each merges and packs a whole canvas
 * (a preview and its commit are two calls), so the cheap sync budget above is far too much.
 */
export const checkpointLimiter = createRateLimiter({ limit: 12, windowMs: 60_000 });
/**
 * Opening a room's event stream, per user: each one holds a server function for up to five
 * minutes. Browsers reconnect every ~4.5 minutes or after a drop; a few tabs fit easily.
 */
export const roomStreamLimiter = createRateLimiter({ limit: 30, windowMs: 60_000 });

// Accounts and sign-in.
/** Starting a sign-in, per IP: a person needs a handful; this stops scripted loops. */
export const signInLimiter = createRateLimiter({ limit: 20, windowMs: 60_000 });
/** "Is this username free?" while typing (debounced in the dialog), per user. */
export const usernameCheckLimiter = createRateLimiter({ limit: 60, windowMs: 60_000 });
/** Saving a username, per user. Changes also rename the person in their rooms. */
export const usernameChangeLimiter = createRateLimiter({ limit: 10, windowMs: 60 * 60_000 });
/** Starting a checkout or opening the billing portal, per user: each calls Paddle's API. */
export const billingLimiter = createRateLimiter({ limit: 10, windowMs: 60_000 });
/** Deleting the account, per user: one real attempt, plus retries if a step failed. */
export const accountDeleteLimiter = createRateLimiter({ limit: 5, windowMs: 60 * 60_000 });
