import "server-only";
import { createRateLimiter } from "@/lib/api/rate-limit";

/** Per-instance runaway-client guard, not a distributed limit or a production capacity claim. */
export const adminReadLimiter = createRateLimiter({ limit: 60, windowMs: 60_000, maxKeys: 256 });
export const adminWriteLimiter = createRateLimiter({ limit: 6, windowMs: 60_000, maxKeys: 256 });
