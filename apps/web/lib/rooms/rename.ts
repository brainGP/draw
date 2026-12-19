import "server-only";
import { trusted, Types, type ClientSession } from "mongoose";
import { Room } from "@/models/Room";

/** Ended-room signatures remain unchanged. A caller may join an audited transaction. */
export async function renameInRooms(
  userId: string,
  name: string,
  session?: ClientSession,
): Promise<void> {
  const id = new Types.ObjectId(userId);
  const participants = () =>
    Room.updateMany(
      { "participants.userId": id, status: trusted({ $ne: "ended" }) },
      { $set: { "participants.$[p].name": name }, $inc: { rev: 1 } },
      { arrayFilters: [{ "p.userId": id }], ...(session ? { session } : {}) },
    );
  const requests = () =>
    Room.updateMany(
      { "requests.userId": id, status: trusted({ $ne: "ended" }) },
      { $set: { "requests.$[q].name": name }, $inc: { rev: 1 } },
      { arrayFilters: [{ "q.userId": id }], ...(session ? { session } : {}) },
    );
  if (session) {
    await participants();
    await requests();
  } else await Promise.all([participants(), requests()]);
}
