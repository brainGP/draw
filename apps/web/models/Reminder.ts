import { Schema, model, models, type InferSchemaType, type Model } from "mongoose";

/**
 * A reminder email that went out, so it never goes twice: `_id` is `kind:roomId:userId`
 * (one per room, person and kind), or `day:userId` for the last email of any kind (at most
 * one a day). Kept 60 days, longer than any room lives.
 */
export const REMINDER_TTL_SECONDS = 60 * 24 * 60 * 60;

const ReminderSchema = new Schema(
  {
    _id: { type: String, required: true },
    sentAt: { type: Date, required: true },
  },
  { collection: "reminders", versionKey: false, autoIndex: false, autoCreate: false },
);

ReminderSchema.index({ sentAt: 1 }, { expireAfterSeconds: REMINDER_TTL_SECONDS });

export type ReminderDoc = InferSchemaType<typeof ReminderSchema>;

export const Reminder: Model<ReminderDoc> =
  (models.Reminder as Model<ReminderDoc>) ?? model("Reminder", ReminderSchema);
