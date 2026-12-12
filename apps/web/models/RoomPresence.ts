import { Schema, model, models, type InferSchemaType, type Model } from "mongoose";

/** A connection that stopped sending heartbeats (crashed instance) is dropped after this. */
export const ROOM_PRESENCE_TTL_SECONDS = 90;

/**
 * One open live connection to a room. The `_id` is "<roomId>:<userId>:<connId>" so a delete
 * event (which carries only the key) still says who went offline.
 */
const RoomPresenceSchema = new Schema(
  {
    _id: { type: String, required: true },
    roomId: { type: Schema.Types.ObjectId, ref: "Room", required: true },
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    seenAt: { type: Date, default: () => new Date() },
  },
  { collection: "roompresence", versionKey: false, autoIndex: false, autoCreate: false },
);

RoomPresenceSchema.index({ roomId: 1 });
RoomPresenceSchema.index({ seenAt: 1 }, { expireAfterSeconds: ROOM_PRESENCE_TTL_SECONDS });

export type RoomPresenceDoc = InferSchemaType<typeof RoomPresenceSchema>;

export const RoomPresence: Model<RoomPresenceDoc> =
  (models.RoomPresence as Model<RoomPresenceDoc>) ?? model("RoomPresence", RoomPresenceSchema);
