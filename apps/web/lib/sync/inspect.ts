import * as Y from "yjs";
import { ApiError } from "@/lib/api/errors";

export type UpdateFacts = {
  /** Drawing ops the update inserts, with the author each claims. */
  ops: { id: string; by: string }[];
  /** `createdBy` values of layers the update creates. */
  layerAuthors: string[];
};

const OP_KINDS = new Set(["stroke", "shape", "text", "fill", "raster"]);

function isOpRecord(v: unknown): v is { id: string; by: string; k: string } {
  if (!v || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  return typeof o.id === "string" && typeof o.by === "string" && OP_KINDS.has(o.k as string);
}

/**
 * Reads what a Yjs update would insert, without applying it to a document. Throws a 400 for
 * bytes that aren't a Yjs update. Deletions carry no author and aren't listed.
 */
export function inspectUpdate(update: Uint8Array): UpdateFacts {
  let decoded: ReturnType<typeof Y.decodeUpdate>;
  try {
    decoded = Y.decodeUpdate(update);
  } catch {
    throw ApiError.badRequest("Not a canvas update");
  }
  const facts: UpdateFacts = { ops: [], layerAuthors: [] };
  for (const s of decoded.structs) {
    if (!(s instanceof Y.Item)) continue;
    const c = s.content;
    if (!(c instanceof Y.ContentAny)) continue;
    for (const v of c.arr) {
      if (s.parentSub === "createdBy") {
        if (typeof v === "string") facts.layerAuthors.push(v);
      } else if (isOpRecord(v)) {
        facts.ops.push({ id: v.id, by: v.by });
      }
    }
  }
  return facts;
}
