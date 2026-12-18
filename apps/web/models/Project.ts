import { Schema, model, models, type InferSchemaType, type Model } from "mongoose";
import {
  CANVAS_MAX_SIDE,
  CANVAS_MIN_SIDE,
  DESCRIPTION_MAX,
  MAX_COLLABORATORS,
  NAME_MAX,
} from "@/lib/projects/constants";

const CollaboratorSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    role: { type: String, enum: ["editor", "viewer"], required: true },
    addedBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
    addedAt: { type: Date, default: () => new Date() },
  },
  { _id: false },
);

/**
 * A drawing project (canvas). Owner-centric: `ownerId` is the single owner;
 * `collaborators` are explicit editor/viewer grants (managed in Phase 7).
 * Artwork data is NOT stored here: the editable document lives in `canvasdocs`
 * (Phase 6) and binaries in GridFS. This document stays small.
 */
const ProjectSchema = new Schema(
  {
    ownerId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    name: { type: String, required: true, trim: true, minlength: 1, maxlength: NAME_MAX },
    description: { type: String, trim: true, maxlength: DESCRIPTION_MAX, default: "" },
    canvasWidth: {
      type: Number,
      required: true,
      min: CANVAS_MIN_SIDE,
      max: CANVAS_MAX_SIDE,
      validate: Number.isInteger,
    },
    canvasHeight: {
      type: Number,
      required: true,
      min: CANVAS_MIN_SIDE,
      max: CANVAS_MAX_SIDE,
      validate: Number.isInteger,
    },
    backgroundColor: { type: String, match: /^#[0-9a-f]{6}$/, default: "#ffffff" },
    backgroundTransparent: { type: Boolean, default: false },
    /** GridFS `thumbnails` bucket file id (immutable; replaced on update). */
    thumbnailFileId: { type: Schema.Types.ObjectId, default: null },
    collaborators: {
      type: [CollaboratorSchema],
      default: [],
      validate: {
        validator: (v: unknown[]) => v.length <= MAX_COLLABORATORS,
        message: `At most ${MAX_COLLABORATORS} collaborators`,
      },
    },
    permissions: {
      /** Share-link access (Phase 7). 'none' = only explicit collaborators. */
      linkAccess: { type: String, enum: ["none", "viewer", "editor"], default: "none" },
      /** Whether collaborators may duplicate the project into their own canvases. */
      collaboratorsCanDuplicate: { type: Boolean, default: true },
    },
    lastEditedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
    // "Recently opened" is per user: see models/ProjectOpen.ts (not stored on the project).
    /** Soft delete. Non-null = in "Recently deleted". */
    deletedAt: { type: Date, default: null },
    /** Save/open lifecycle fence: conflicts with deletion without changing activity timestamps. */
    canvasWriteRevision: { type: Number, default: 0 },
    /** Explicit checkpoint generation. Missing on legacy canvases means zero. */
    canvasEpoch: { type: Number, default: 0, min: 0, validate: Number.isSafeInteger },
    /** Idempotency token for the latest owner-confirmed checkpoint. */
    checkpointRequestId: { type: String, default: null },
    /**
     * F8: set once, the first time any authorized device saves artwork for this project
     * LOCALLY (Phase 3 saves only on the device). It means "a drawing exists somewhere",
     * NOT that artwork is on the server, backed up, or synced. While set, the canvas size and
     * background can't change through the API (the drawing's own copy would disagree).
     * Never copied by duplicate (the copy has no artwork). Missing on older projects = null.
     */
    drawingStartedAt: { type: Date, default: null },
    /**
     * Set on canvases made by a draw-together room. Their artwork is also kept on the server
     * (`canvasupdates`) and synced live. Missing on solo canvases = null.
     */
    roomId: { type: Schema.Types.ObjectId, ref: "Room", default: null },
    /**
     * The kind of room that made it ("side-by-side"…), so its group can still be shown once
     * the room itself has expired. Missing on solo canvases, game canvases and older ones.
     */
    roomMode: { type: String, default: null },
    /**
     * Room canvases only: when the daily job found the room gone, so the canvas stands on its
     * own now (a canvas nobody drew on is deleted then instead). Null while the room lives.
     */
    roomClosedAt: { type: Date, default: null },
    /**
     * When the daily job packed this room canvas's history into one compressed row (cold
     * storage, read back transparently). Cleared by the next edit, so it can be packed again.
     */
    archivedAt: { type: Date, default: null },
  },
  { timestamps: true, collection: "projects" },
);

const nameCollation = { locale: "en", strength: 2 } as const;

// Canvases page listing (owner), one index per sort order; `_id` makes cursors stable.
ProjectSchema.index({ ownerId: 1, deletedAt: 1, updatedAt: -1, _id: -1 });
ProjectSchema.index({ ownerId: 1, deletedAt: 1, createdAt: -1, _id: -1 });
ProjectSchema.index({ ownerId: 1, deletedAt: 1, name: 1, _id: 1 }, { collation: nameCollation });
// "Shared with me" and the access check for collaborators.
ProjectSchema.index({ "collaborators.userId": 1, deletedAt: 1, updatedAt: -1 });
// The daily job (lib/maintenance): room canvases whose room may have closed, and closed ones
// not packed yet. Only room canvases are in it.
ProjectSchema.index(
  { archivedAt: 1, roomClosedAt: 1, _id: 1 },
  { partialFilterExpression: { roomId: { $type: "objectId" } } },
);
// The daily job: "Recently deleted" past its 30 days.
ProjectSchema.index(
  { deletedAt: 1 },
  { partialFilterExpression: { deletedAt: { $type: "date" } } },
);

export const PROJECT_NAME_COLLATION = nameCollation;

export type ProjectDoc = InferSchemaType<typeof ProjectSchema>;

export const Project: Model<ProjectDoc> =
  (models.Project as Model<ProjectDoc>) ?? model("Project", ProjectSchema);
