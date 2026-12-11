import { Schema, model, models, type InferSchemaType, type Model } from "mongoose";

const UserSchema = new Schema(
  {
    name: { type: String, trim: true, maxlength: 200, default: null },
    email: { type: String, required: true, lowercase: true, trim: true, maxlength: 320 },
    emailVerified: { type: Date, default: null },
    image: { type: String, maxlength: 2048, default: null },
    // Denormalized count of owned, non-deleted projects (enforces the 100 cap in Phase 2).
    projectCount: { type: Number, default: 0, min: 0 },
  },
  { timestamps: true, collection: "users" },
);

UserSchema.index({ email: 1 }, { unique: true });

export type UserDoc = InferSchemaType<typeof UserSchema>;

export const User: Model<UserDoc> = (models.User as Model<UserDoc>) ?? model("User", UserSchema);
