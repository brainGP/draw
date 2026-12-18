import { Schema, model, models, type InferSchemaType, type Model } from "mongoose";
import { guardCanvasWrites } from "@/lib/sync/canvas-write-guard";

/**
 * The server copy of a room canvas: its Yjs updates, in arrival order. Reading merges them
 * (Y.mergeUpdates); long histories are compacted into one `compacted` update. Solo canvases
 * never write here: their artwork stays on the device.
 *
 * `opIds` lists the drawing ops an update inserted, so a later update that re-inserts one of
 * them (an undo of a removal) can be recognised as a restore, not a forgery.
 */
const CanvasUpdateSchema = new Schema(
  {
    projectId: { type: Schema.Types.ObjectId, ref: "Project", required: true },
    /** Old generations are immutable recovery data; missing means legacy epoch zero. */
    epoch: { type: Number, default: 0, min: 0, validate: Number.isSafeInteger },
    roomId: { type: Schema.Types.ObjectId, ref: "Room", default: null },
    by: { type: Schema.Types.ObjectId, ref: "User", default: null },
    update: { type: Buffer, required: true },
    opIds: { type: [String], default: [] },
    compacted: { type: Boolean, default: false },
    /**
     * Set on a packed row (compaction or archive): `update` uses this codec (lib/sync/codec.ts).
     * Missing on ordinary rows, whose `update` is the raw Yjs update.
     */
    codec: { type: String, enum: ["zstd", "br"], default: undefined },
    createdAt: { type: Date, default: () => new Date() },
  },
  { collection: "canvasupdates", versionKey: false, autoIndex: false, autoCreate: false },
);

// Reading a canvas in order, and compaction.
CanvasUpdateSchema.index({ projectId: 1, _id: 1 });
// "Was this op ever on the canvas?" (restores pass the author check).
CanvasUpdateSchema.index({ projectId: 1, opIds: 1 });

// Every write must come from lib/sync/canvas-store.ts (see the guard).
guardCanvasWrites(CanvasUpdateSchema, "canvasupdates");

export type CanvasUpdateDoc = InferSchemaType<typeof CanvasUpdateSchema>;

export const CanvasUpdate: Model<CanvasUpdateDoc> =
  (models.CanvasUpdate as Model<CanvasUpdateDoc>) ?? model("CanvasUpdate", CanvasUpdateSchema);
