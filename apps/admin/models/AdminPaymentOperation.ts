import { Schema, model, models, type Model, type InferSchemaType } from "mongoose";

/** One lifetime slot per refund transaction / cancellation subscription. No automatic retry of sends. */
const schema = new Schema(
  {
    _id: { type: String, required: true },
    operationId: { type: String, required: true, immutable: true },
    userId: { type: Schema.Types.ObjectId, required: true, immutable: true },
    environment: { type: String, enum: ["sandbox", "production"], required: true, immutable: true },
    action: {
      type: String,
      enum: ["paddle.refund", "paddle.cancel"],
      required: true,
      immutable: true,
    },
    subscriptionId: { type: String, required: true, immutable: true },
    transactionId: { type: String, default: null, immutable: true },
    amount: { type: String, default: null, immutable: true },
    currency: { type: String, default: null, immutable: true },
    reason: { type: String, required: true, immutable: true },
    state: {
      type: String,
      enum: ["ready", "sending", "submitted", "confirmed", "held", "uncertain"],
      required: true,
    },
    providerId: { type: String, default: null },
    createdAt: { type: Date, required: true, immutable: true },
    updatedAt: { type: Date, required: true },
  },
  { collection: "adminpaymentoperations", autoCreate: false, autoIndex: false, versionKey: false },
);
schema.index({ operationId: 1 }, { unique: true });
export type AdminPaymentOperationDoc = InferSchemaType<typeof schema>;
export const AdminPaymentOperation =
  (models.AdminPaymentOperation as Model<AdminPaymentOperationDoc>) ??
  model("AdminPaymentOperation", schema);
