import { Schema, model, models, type InferSchemaType, type Model } from "mongoose";

/** Recent-activity records older than this expire automatically (TTL index). */
export const PROJECT_OPEN_TTL_SECONDS = 365 * 24 * 60 * 60;

/**
 * When a user last opened a project: one small document per (user, project).
 *
 * This is per-user state, so it lives outside the shared `projects` document: a
 * collaborator opening a shared canvas only touches their own record, and opening never
 * writes to the project. Access is never granted by this collection. Listing joins back
 * to `projects` with the normal access filter, so trashed, unshared or purged projects
 * never appear.
 */
const ProjectOpenSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    projectId: { type: Schema.Types.ObjectId, ref: "Project", required: true },
    openedAt: { type: Date, required: true },
  },
  { collection: "projectopens", versionKey: false },
);

// One record per user and project (upserted on open).
ProjectOpenSchema.index({ userId: 1, projectId: 1 }, { unique: true });
// "Recently opened" listing with a stable keyset cursor.
ProjectOpenSchema.index({ userId: 1, openedAt: -1, projectId: -1 });
// Cleanup when a project is permanently deleted.
ProjectOpenSchema.index({ projectId: 1 });
// Old activity expires on its own.
ProjectOpenSchema.index({ openedAt: 1 }, { expireAfterSeconds: PROJECT_OPEN_TTL_SECONDS });

export type ProjectOpenDoc = InferSchemaType<typeof ProjectOpenSchema>;

export const ProjectOpen: Model<ProjectOpenDoc> =
  (models.ProjectOpen as Model<ProjectOpenDoc>) ?? model("ProjectOpen", ProjectOpenSchema);
