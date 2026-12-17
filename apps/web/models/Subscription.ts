import { Schema, model, models, type InferSchemaType, type Model } from "mongoose";
import { PAID_PLANS } from "@/lib/billing/plans";

/**
 * How a subscription row stands (lib/billing/subscriptions.ts):
 * - `active`: the period is paid and may renew;
 * - `canceled`: it won't renew, but Pro stays until `endsAt`;
 * - `revoked`: no Pro from this row at all (refund, chargeback, a grant taken back). A
 *   provider's row stays revoked: later reports about it can't give its Pro back.
 */
export const SUBSCRIPTION_STATUSES = ["active", "canceled", "revoked"] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

/**
 * Where a row came from:
 * - `manual`: Pro given by the owner (testers, friends), no payment behind it;
 * - `legacy`: Pro that was already in `User.billing` before subscriptions existed, adopted
 *   the first time a row is recorded for that person so it isn't lost;
 * - `provider`: a payment provider's subscription (stage C3, step 3). Only these carry
 *   `provider` and `externalId`.
 */
export const SUBSCRIPTION_SOURCES = ["manual", "legacy", "provider"] as const;
export type SubscriptionSource = (typeof SUBSCRIPTION_SOURCES)[number];

/** Only rows from a provider take part, so manual and legacy rows never collide. */
export const SUBSCRIPTION_EXTERNAL_FILTER = {
  provider: { $type: "string" },
  externalId: { $type: "string" },
};

/**
 * One period of Pro for one person, from any source (stage C3, step 2). Provider-agnostic:
 * no prices, no payment details, nothing a provider would need to charge anyone.
 *
 * These rows are the record of *why* someone has Pro. `User.billing` stays what every limit
 * reads (lib/billing/gate.ts); it is derived from these rows and written in the same
 * transaction by lib/billing/subscriptions.ts, the only writer of this collection.
 */
const SubscriptionSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    plan: { type: String, enum: PAID_PLANS, required: true },
    status: { type: String, enum: SUBSCRIPTION_STATUSES, required: true },
    source: { type: String, enum: SUBSCRIPTION_SOURCES, required: true },
    /** Pro from this row starts at `startsAt` (inclusive) and ends at `endsAt` (exclusive). */
    startsAt: { type: Date, required: true },
    endsAt: { type: Date, required: true },
    /** The provider's name, lowercase (e.g. "paddle"). Null unless `source` is provider. */
    provider: { type: String, default: null, maxlength: 32 },
    /** The provider's own id for this subscription. Null unless `source` is provider. */
    externalId: { type: String, default: null, maxlength: 200 },
    /**
     * When the provider's newest applied report about this row happened (its own event time).
     * Reports can arrive out of order; an older one never overwrites a newer one. Null unless
     * `source` is provider, and on provider rows recorded without an event time.
     */
    providerEventAt: { type: Date, default: null },
    /** Refund cancellation outbox: committed together with local revocation. */
    providerCancellationPending: { type: Boolean, default: false },
    /** Only set after Paddle confirms immediate, terminal cancellation. */
    providerCanceledAt: { type: Date, default: null },
  },
  // Indexes are created by `npm run db:indexes`, never on connect (production safety).
  { timestamps: true, collection: "subscriptions", autoIndex: false },
);

SubscriptionSchema.index({ userId: 1 });
SubscriptionSchema.index(
  { provider: 1, externalId: 1 },
  {
    unique: true,
    partialFilterExpression: SUBSCRIPTION_EXTERNAL_FILTER,
    name: "provider_external_unique",
  },
);

export type SubscriptionDoc = InferSchemaType<typeof SubscriptionSchema>;

export const Subscription: Model<SubscriptionDoc> =
  (models.Subscription as Model<SubscriptionDoc>) ?? model("Subscription", SubscriptionSchema);
