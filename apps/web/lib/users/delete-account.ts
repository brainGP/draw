import "server-only";
import { trusted, Types } from "mongoose";
import { connectDB } from "@/lib/db/connect";
import { deleteProjectFiles } from "@/lib/projects/service";
import { Account } from "@/models/Account";
import { CanvasDoc } from "@/models/CanvasDoc";
import { CanvasUpdate } from "@/models/CanvasUpdate";
import { Project } from "@/models/Project";
import { ProjectOpen } from "@/models/ProjectOpen";
import { Room } from "@/models/Room";
import { expiryFor } from "@/lib/rooms/constants";
import { RoomLive } from "@/models/RoomLive";
import { RoomPresence } from "@/models/RoomPresence";
import { Session } from "@/models/Session";
import { User } from "@/models/User";

/**
 * Deletes an account and everything that is theirs (docs/SECURITY_PLAN.md §7.16, and what
 * /privacy and /data-deletion promise):
 *
 * - their canvases (including "Recently deleted" and canvases from rooms), with the saved
 *   drawing, history and thumbnails;
 * - their place in rooms: they leave every room, and rooms they host end;
 * - their sign-in links (Google/Facebook/Apple), sessions and the user record.
 *
 * Strokes they drew on other people's canvases stay part of those drawings (like a page
 * in a shared sketchbook) but no longer point to them: author ids on stored updates and
 * "last edited by" are cleared.
 *
 * Each step is safe to repeat, so a failure halfway is finished by running it again. The
 * user record goes last: until then the person can still sign in and retry.
 */
export async function deleteAccount(userId: string): Promise<void> {
  await connectDB();
  const _id = new Types.ObjectId(userId);

  // 1. Their canvases, one by one (each takes its files and canvas data with it).
  const owned = await Project.find({ ownerId: _id })
    .select({ _id: 1 })
    .lean<{ _id: Types.ObjectId }[]>();
  for (const { _id: projectId } of owned) {
    await Promise.all([
      ProjectOpen.deleteMany({ projectId }),
      CanvasUpdate.deleteMany({ projectId }),
      CanvasDoc.deleteOne({ _id: projectId }),
      RoomLive.deleteMany({ projectId }),
      deleteProjectFiles(projectId.toString()),
    ]);
    await Project.deleteOne({ _id: projectId });
  }

  // 2. Rooms: hosted ones end; they leave every room.
  await Room.updateMany(
    { hostId: _id, status: trusted({ $ne: "ended" }) },
    {
      $set: {
        status: "ended",
        endedAt: new Date(),
        roundEndsAt: null,
        pausedRemainingMs: null,
        expiresAt: expiryFor("ended", new Date()),
      },
      $inc: { rev: 1 },
    },
  );
  await Room.updateMany(
    { "participants.userId": _id },
    { $pull: { participants: { userId: _id } }, $inc: { rev: 1 } },
  );
  await Room.updateMany(
    { "requests.userId": _id },
    { $pull: { requests: { userId: _id } }, $inc: { rev: 1 } },
  );
  await Promise.all([
    RoomPresence.deleteMany({ userId: _id }),
    RoomLive.deleteMany({ userId: _id }),
  ]);

  // 3. Traces on other people's canvases: access grants, opens, author ids.
  await Promise.all([
    Project.updateMany(
      { "collaborators.userId": _id },
      { $pull: { collaborators: { userId: _id } } },
    ),
    Project.updateMany(
      { lastEditedBy: _id },
      { $set: { lastEditedBy: null } },
      { timestamps: false },
    ),
    CanvasUpdate.updateMany({ by: _id }, { $set: { by: null } }),
    ProjectOpen.deleteMany({ userId: _id }),
  ]);

  // 4. Sign-in: provider links, sessions, then the account itself.
  await Promise.all([Account.deleteMany({ userId: _id }), Session.deleteMany({ userId: _id })]);
  await User.deleteOne({ _id });
}
