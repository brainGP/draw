import { Schema, model, models, type InferSchemaType, type Model } from "mongoose";

/** OAuth account link (Auth.js). One row per (provider, providerAccountId). */
const AccountSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    type: { type: String, required: true },
    provider: { type: String, required: true },
    providerAccountId: { type: String, required: true },
    // OAuth tokens are stored because Auth.js passes them; Phase 1 never uses them.
    // They are excluded from every query projection by default (`select: false`).
    refresh_token: { type: String, select: false },
    access_token: { type: String, select: false },
    id_token: { type: String, select: false },
    expires_at: Number,
    token_type: String,
    scope: String,
    session_state: String,
  },
  { timestamps: true, collection: "accounts" },
);

AccountSchema.index({ provider: 1, providerAccountId: 1 }, { unique: true });

export type AccountDoc = InferSchemaType<typeof AccountSchema>;

export const Account: Model<AccountDoc> =
  (models.Account as Model<AccountDoc>) ?? model("Account", AccountSchema);
