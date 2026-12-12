import { Schema, model, models, type InferSchemaType, type Model } from "mongoose";

/** Live stroke samples are only for the next few seconds; leftovers expire. */
export const ROOM_LIVE_TTL_SECONDS = 120;

/**
 * A slice of a stroke someone is drawing right now, relayed to the room through the change
 * stream so the others see it before it's finished. Never read back: the finished stroke
 * arrives as a canvas update.
 */
const RoomLiveSchema = new Schema(
  {
    roomId: { type: Schema.Types.ObjectId, ref: "Room", required: true },
    projectId: { type: Schema.Types.ObjectId, ref: "Project", required: true },
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    strokeId: { type: String, required: true },
    seq: { type: Number, required: true },
    /** Canvas px and pressure, flattened: x, y, p, x, y, p… */
    pts: { type: [Number], default: [] },
    style: {
      color: { type: Number, required: true },
      size: { type: Number, required: true },
      opacity: { type: Number, required: true },
      erase: { type: Boolean, default: false },
    },
    done: { type: Boolean, default: false },
    createdAt: { type: Date, default: () => new Date() },
  },
  { collection: "roomlive", versionKey: false, autoIndex: false, autoCreate: false },
);

RoomLiveSchema.index({ createdAt: 1 }, { expireAfterSeconds: ROOM_LIVE_TTL_SECONDS });

export type RoomLiveDoc = InferSchemaType<typeof RoomLiveSchema>;

export const RoomLive: Model<RoomLiveDoc> =
  (models.RoomLive as Model<RoomLiveDoc>) ?? model("RoomLive", RoomLiveSchema);
