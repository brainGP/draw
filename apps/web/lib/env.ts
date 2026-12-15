import "server-only";
import { z } from "zod";

/**
 * Server-only environment. Validated lazily (on first use) so that `next build`
 * does not require secrets; a missing variable fails loudly at request time
 * with the variable name, never its value.
 */
const ServerEnv = z.object({
  MONGODB_URI: z
    .string({ error: "MONGODB_URI is not set" })
    .regex(/^mongodb(\+srv)?:\/\//, "MONGODB_URI must start with mongodb:// or mongodb+srv://"),
  MONGODB_DB: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,38}$/, "MONGODB_DB must be a plain database name")
    .default("drawtogether"),
  /**
   * Connections per server instance (MongoDB driver pool). Each live stroke slice uses a
   * connection for a few milliseconds; raise it for busy instances (see docs/PERFORMANCE.md).
   */
  MONGODB_MAX_POOL_SIZE: z.coerce.number().int().min(1).max(500).default(10),
});

export type ServerEnv = z.infer<typeof ServerEnv>;

let cached: ServerEnv | undefined;

export function serverEnv(): ServerEnv {
  if (cached) return cached;
  const parsed = ServerEnv.safeParse(process.env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
    throw new Error(`Invalid server environment:\n  ${problems.join("\n  ")}`);
  }
  cached = parsed.data;
  return cached;
}
