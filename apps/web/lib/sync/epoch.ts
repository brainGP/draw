import { ApiError } from "@/lib/api/errors";

/** Missing header is a legacy epoch-zero client, never the currently active epoch. */
export function requestCanvasEpoch(req: Request): number {
  const value = req.headers.get("X-Canvas-Epoch");
  if (value === null) return 0;
  if (!/^(0|[1-9][0-9]*)$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw ApiError.badRequest("Invalid canvas generation");
  }
  return Number(value);
}
