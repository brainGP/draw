import { Schema, model, models, type InferSchemaType, type Model } from "mongoose";

/**
 * Database session (Auth.js "database" strategy). The browser only holds the opaque
 * `sessionToken` in an httpOnly cookie, so sessions can be revoked server-side.
 */
const SessionSchema = new Schema(
  {
    sessionToken: { type: String, required: true },
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    expires: { type: Date, required: true },
  },
  { timestamps: true, collection: "sessions" },
);

SessionSchema.index({ sessionToken: 1 }, { unique: true });
// MongoDB removes each session document once `expires` has passed.
SessionSchema.index({ expires: 1 }, { expireAfterSeconds: 0 });

export type SessionDoc = InferSchemaType<typeof SessionSchema>;

export const Session: Model<SessionDoc> =
  (models.Session as Model<SessionDoc>) ?? model("Session", SessionSchema);
