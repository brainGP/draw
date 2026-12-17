import { Schema, model, models, type InferSchemaType, type Model } from "mongoose";
import { PLAN_IDS } from "@/lib/billing/plans";

const UserSchema = new Schema(
  {
    name: { type: String, trim: true, maxlength: 200, default: null },
    email: { type: String, required: true, lowercase: true, trim: true, maxlength: 320 },
    emailVerified: { type: Date, default: null },
    image: { type: String, maxlength: 2048, default: null },
    /**
     * The unique name others see when drawing together (lib/users/username.ts). Missing
     * until the person picks one right after their first sign-in.
     */
    username: { type: String, lowercase: true, trim: true, maxlength: 20 },
    // Denormalized count of owned, non-deleted projects (enforces the 100 cap in Phase 2).
    projectCount: { type: Number, default: 0, min: 0 },
    /** Emails about rooms going quiet (lib/maintenance/reminders.ts). Off from settings or a link in the email. */
    emailReminders: { type: Boolean, default: true },
    /**
     * The person's plan as the server knows it (lib/billing/entitlements.ts). Missing on every
     * account from before billing, which means Free. Only lib/billing/gate.ts writes it. Since
     * stage C3 step 2 it is derived from the person's subscription rows (models/Subscription.ts,
     * lib/billing/subscriptions.ts) whenever they have any; with none, it stays as stored.
     */
    billing: {
      plan: { type: String, enum: PLAN_IDS },
      proUntil: { type: Date },
    },
    /**
     * Bumped by every plan change and every plan-dependent addition, inside their
     * transactions, so the two can't commit past each other (lib/billing/gate.ts).
     */
    entitlementGate: { type: Number },
    /** Durable checkout reservation; never expires automatically after an ambiguous API failure. */
    billingCheckout: {
      type: new Schema(
        {
          token: { type: String, required: true },
          interval: { type: String, enum: ["month", "year"], required: true },
          environment: { type: String, enum: ["sandbox", "production"], required: true },
          transactionId: { type: String, default: null },
        },
        { _id: false },
      ),
      default: null,
    },
    /** Blocks purchases from the first deletion attempt through all retryable cleanup steps. */
    billingDeletionRequested: { type: Boolean, default: false },
  },
  // Indexes are created by `npm run db:indexes`, never on connect (production safety).
  { timestamps: true, collection: "users", autoIndex: false },
);

UserSchema.index({ email: 1 }, { unique: true });
/** Only documents that have a username take part, so users without one never collide. */
export const USERNAME_INDEX_FILTER = { username: { $type: "string" } };
UserSchema.index(
  { username: 1 },
  { unique: true, partialFilterExpression: USERNAME_INDEX_FILTER, name: "username_unique" },
);

export type UserDoc = InferSchemaType<typeof UserSchema>;

export const User: Model<UserDoc> = (models.User as Model<UserDoc>) ?? model("User", UserSchema);
