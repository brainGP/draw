import { Schema, model, models, type Model, type InferSchemaType } from "mongoose";

/** Provision explicitly before enabling actions; no collection/index creation on connect. */
const schema = new Schema(
  {
    _id: { type: String, required: true },
    actorId: { type: Schema.Types.ObjectId, required: true, immutable: true },
    targetId: { type: Schema.Types.ObjectId, required: true, immutable: true },
    action: {
      type: String,
      enum: [
        "profile.update",
        "sessions.revoke",
        "room.end",
        "pro.grant",
        "pro.revoke",
        "paddle.cancel",
        "paddle.refund",
      ],
      required: true,
      immutable: true,
    },
    requestHash: { type: String, required: true, immutable: true },
    reason: { type: String, required: true, maxlength: 500, immutable: true },
    before: { type: Schema.Types.Mixed, required: true, immutable: true },
    after: { type: Schema.Types.Mixed, required: true, immutable: true },
    result: { type: Schema.Types.Mixed, required: true, immutable: true },
    createdAt: { type: Date, required: true, immutable: true },
  },
  { collection: "adminaudit", versionKey: false, autoCreate: false, autoIndex: false },
);
schema.index({ createdAt: -1, _id: -1 });
export type AdminAuditDoc = InferSchemaType<typeof schema>;
export const AdminAudit =
  (models.AdminAudit as Model<AdminAuditDoc>) ?? model("AdminAudit", schema);
