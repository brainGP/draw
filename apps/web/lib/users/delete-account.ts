import "server-only";
import { trusted, Types } from "mongoose";
import { connectDB } from "@/lib/db/connect";
import { ApiError } from "@/lib/api/errors";
import {
  assertBillingDeletionReady,
  prepareAccountBillingDeletion,
} from "@/lib/billing/paddle/lifecycle";
import { gateOwner } from "@/lib/billing/gate";
import { deleteProjectForGood } from "@/lib/projects/service";
import { clearCanvasAuthor } from "@/lib/sync/canvas-store";
import { Account } from "@/models/Account";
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

  await prepareAccountBillingDeletion(_id);

  // 1. Their canvases, one by one (each takes its files and canvas data with it).
  const owned = await Project.find({ ownerId: _id })
    .select({ _id: 1 })
    .lean<{ _id: Types.ObjectId }[]>();
  for (const { _id: projectId } of owned) {
    await deleteProjectForGood({ _id: projectId, ownerId: _id });
  }

  // 2. Rooms: hosted ones end; they leave every room.
  const now = new Date();
  await Room.updateMany(
    {
      hostId: _id,
      status: trusted({ $ne: "ended" }),
      expiresAt: trusted({ $type: "date", $gt: now }),
    },
    {
      $set: {
        status: "ended",
        endedAt: now,
        roundEndsAt: null,
        pausedRemainingMs: null,
        expiresAt: expiryFor("ended", now),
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
    clearCanvasAuthor(_id),
    ProjectOpen.deleteMany({ userId: _id }),
  ]);

  // 4. Sign-in: provider links, sessions, then the account itself.
  const m = await connectDB();
  await m.connection.transaction(async (session) => {
    // New canvases/hosted rooms reserve through this same owner document. If one
    // appeared after our initial scan, leave login intact so deletion can be retried.
    if (!(await gateOwner(_id, session))) return;
    await assertBillingDeletionReady(_id, session);
    if (
      (await Project.exists({ ownerId: _id }).session(session)) ||
      (await Room.exists({
        hostId: _id,
        status: trusted({ $ne: "ended" }),
        expiresAt: trusted({ $type: "date", $gt: new Date() }),
      }).session(session))
    )
      throw new ApiError(503, "BUSY", "Account changed during deletion. Please retry.");
    await Account.deleteMany({ userId: _id }, { session });
    await Session.deleteMany({ userId: _id }, { session });
    await User.deleteOne({ _id }, { session });
  });
}
