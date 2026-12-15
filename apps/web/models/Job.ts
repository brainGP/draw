import { Schema, model, models, type InferSchemaType, type Model } from "mongoose";

/**
 * A scheduled job's lease and last result (`_id` is the job's name). While `leaseUntil` is
 * ahead, another run of the same job steps aside, so two triggers never work at once.
 */
const JobSchema = new Schema(
  {
    _id: { type: String, required: true },
    leaseUntil: { type: Date, required: true },
    lastRunAt: { type: Date, default: null },
    lastResult: { type: Schema.Types.Mixed, default: null },
  },
  { collection: "jobs", versionKey: false, autoIndex: false, autoCreate: false },
);

export type JobDoc = InferSchemaType<typeof JobSchema>;

export const Job: Model<JobDoc> = (models.Job as Model<JobDoc>) ?? model("Job", JobSchema);
