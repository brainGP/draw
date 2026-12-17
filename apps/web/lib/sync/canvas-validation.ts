import "server-only";
import * as Y from "yjs";
import {
  createInspectionDoc,
  inspectDocument,
  inspectDocumentState,
  type DocumentInspection,
} from "@drawtogether/engine";
import { ApiError } from "@/lib/api/errors";

/** Recovery errors must not be swallowed as an empty copy or an offline save. */
export function isCanvasRecoveryError(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    [
      "CANVAS_RECOVERY_REQUIRED",
      "CANVAS_SCHEMA_UNSUPPORTED",
      "CANVAS_PROCESSING_REQUIRED",
    ].includes(error.code)
  );
}

function checked(result: DocumentInspection, stored: boolean): number {
  if (result.status === "valid") return result.layers;
  const details = { issue: result.issue };
  if (result.status === "unsupported") {
    throw new ApiError(
      409,
      "CANVAS_SCHEMA_UNSUPPORTED",
      "This canvas needs a newer version of CanvasTogether. Its saved artwork is unchanged.",
      details,
    );
  }
  if (result.status === "budget") {
    throw new ApiError(
      409,
      "CANVAS_PROCESSING_REQUIRED",
      "This canvas needs additional processing before it can be edited. Its saved artwork is unchanged.",
      details,
    );
  }
  throw stored
    ? new ApiError(
        409,
        "CANVAS_RECOVERY_REQUIRED",
        "This canvas needs recovery and is read-only. Its saved artwork is unchanged.",
        details,
      )
    : new ApiError(
        400,
        "INVALID_CANVAS_STRUCTURE",
        "This change would make the canvas invalid.",
        details,
      );
}

export function validateStoredState(state: Uint8Array, allowEmpty = false): number {
  return checked(inspectDocumentState(state, { allowEmpty }), true);
}

/** Validate the baseline first: ordinary saves are never an implicit repair operation. */
export function validateCanvasChange(state: Uint8Array | null, update: Uint8Array) {
  const doc = createInspectionDoc();
  try {
    if (state) {
      try {
        Y.applyUpdate(doc, state);
      } catch {
        throw new ApiError(
          409,
          "CANVAS_RECOVERY_REQUIRED",
          "This canvas needs recovery and is read-only. Its saved artwork is unchanged.",
        );
      }
    }
    const before = state ? checked(inspectDocument(doc), true) : 0;
    try {
      Y.applyUpdate(doc, update);
    } catch {
      throw new ApiError(
        400,
        "INVALID_CANVAS_STRUCTURE",
        "This change is not a valid canvas update.",
      );
    }
    const after = checked(inspectDocument(doc), false);
    return { before, after };
  } finally {
    doc.destroy();
  }
}
