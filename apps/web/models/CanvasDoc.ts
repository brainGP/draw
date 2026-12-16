import { Schema, model, models, type InferSchemaType, type Model } from "mongoose";
import { guardCanvasWrites } from "@/lib/sync/canvas-write-guard";

/**
 * The server copy of a solo canvas: its whole Yjs document (every stroke, fill and layer: the
 * artwork itself, not a picture of it), compressed losslessly (lib/sync/codec.ts). One document
 * per canvas, keyed by the project id, so it needs no index of its own. Room canvases keep
 * their history in `canvasupdates` instead.
 *
 * `rev` counts saves: a save only replaces the revision it read (compare-and-swap), so two
 * devices saving at once never lose each other's strokes (the loser merges again).
 */
const CanvasDocSchema = new Schema(
  {
    _id: { type: Schema.Types.ObjectId, ref: "Project", required: true },
    codec: { type: String, enum: ["zstd", "br"], required: true },
    state: { type: Buffer, required: true },
    /** Size before compression, for limits and monitoring. */
    rawBytes: { type: Number, required: true, min: 0 },
    rev: { type: Number, required: true, min: 1 },
    updatedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
    updatedAt: { type: Date, default: () => new Date() },
    /** When the daily job last rewrote it without deleted content; a save clears it. */
    packedAt: { type: Date, default: null },
  },
  { collection: "canvasdocs", versionKey: false, autoIndex: false, autoCreate: false },
);

// The daily job: canvases untouched for a while that it hasn't repacked yet.
CanvasDocSchema.index({ packedAt: 1, updatedAt: 1 });

// Every write must come from lib/sync/canvas-store.ts (see the guard).
guardCanvasWrites(CanvasDocSchema, "canvasdocs");

export type CanvasDocDoc = InferSchemaType<typeof CanvasDocSchema>;

export const CanvasDoc: Model<CanvasDocDoc> =
  (models.CanvasDoc as Model<CanvasDocDoc>) ?? model("CanvasDoc", CanvasDocSchema);
