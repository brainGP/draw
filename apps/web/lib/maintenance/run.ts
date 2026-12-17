import "server-only";
import { trusted, type Types } from "mongoose";
import { retryPaddleCancellations } from "@/lib/billing/paddle/lifecycle";
import { connectDB } from "@/lib/db/connect";
import {
  deleteProjectForGood,
  pendingProjectDeletions,
  retryProjectDeletion,
} from "@/lib/projects/service";
import { TRASH_KEEP_DAYS } from "@/lib/projects/constants";
import {
  canvasCleanupStatus,
  archiveRoomCanvas,
  quietSoloCanvasIds,
  repackSoloCanvas,
  roomCanvasCleanupStatus,
  type PackResult,
} from "@/lib/sync/canvas-store";
import { Job } from "@/models/Job";
import { Project } from "@/models/Project";
import { Room } from "@/models/Room";
import { sendRoomReminders } from "./reminders";

/**
 * The daily clean-up (app/api/cron/maintenance). Each step works in batches and stops at the
 * deadline; everything it does is safe to repeat, so the next run carries on where this one
 * stopped. In order:
 *
 *  1. Room canvases whose room has closed: deleted if nobody ever drew on them (their owner
 *     gets the slot back), otherwise marked as standing on their own (`roomClosedAt`).
 *  2. Those that stayed quiet for a month: packed into cold storage (one compressed row).
 *  3. Solo canvases quiet for a month: rewritten without deleted content.
 *  4. "Recently deleted" past its 30 days: deleted for good.
 *  5. Reminder emails about rooms going quiet (only once email is set up).
 *
 * A canvas with a drawing on it is never deleted by this job, unless its owner put it in the
 * trash themselves.
 */

const DAY = 24 * 60 * 60 * 1000;
export const QUIET_BEFORE_PACKING_MS = 30 * DAY;
export const TRASH_KEEP_MS = TRASH_KEEP_DAYS * DAY;
/** An empty room canvas touched this recently is left for another day (someone may be on it). */
const EMPTY_GRACE_MS = DAY;
/**
 * The day these rules started (2026-12-16, Mongolia time). Anything older counts as if it
 * was last touched on that day, so data from before is never judged by its real age: the
 * first packing and trash purge come 30 days after it, an empty canvas a day after it.
 */
export const DATA_EPOCH = new Date("2026-12-16T00:00:00+08:00");
const LEASE_MS = 10 * 60 * 1000;
const JOB_ID = "maintenance";

export type MaintenanceOptions = {
  now?: Date;
  /** Stop starting new work after this long (stays under the function's time limit). */
  budgetMs?: number;
  /** Tests only: when the rules started (default `DATA_EPOCH`). */
  dataEpoch?: Date;
  batch?: number;
};

export type MaintenanceResult = {
  ran: boolean;
  done: boolean;
  ms: number;
  emptyCanvasesDeleted: number;
  canvasesClosed: number;
  roomCanvasesPacked: number;
  soloCanvasesPacked: number;
  bytesSaved: number;
  trashDeleted: number;
  remindersSent: number;
  emailsSent: number;
  errors: number;
};

export async function runMaintenance(opts: MaintenanceOptions = {}): Promise<MaintenanceResult> {
  const now = opts.now ?? new Date();
  const epoch = (opts.dataEpoch ?? DATA_EPOCH).getTime();
  const started = Date.now();
  const deadline = started + (opts.budgetMs ?? 240_000);
  const batch = opts.batch ?? 200;
  const r: MaintenanceResult = {
    ran: false,
    done: false,
    ms: 0,
    emptyCanvasesDeleted: 0,
    canvasesClosed: 0,
    roomCanvasesPacked: 0,
    soloCanvasesPacked: 0,
    bytesSaved: 0,
    trashDeleted: 0,
    remindersSent: 0,
    emailsSent: 0,
    errors: 0,
  };
  await connectDB();
  const leaseUntil = await takeLease();
  if (!leaseUntil) {
    r.ms = Date.now() - started;
    return r; // another run is at work
  }
  r.ran = true;
  const timeLeft = () => Date.now() < deadline;
  const packed = (p: PackResult | null) => {
    if (p) r.bytesSaved += Math.max(0, p.bytesBefore - p.bytesAfter);
    return !!p;
  };
  /** One item: an error is counted (no details: they could name data) and the run goes on. */
  const each = async (fn: () => Promise<void>) => {
    try {
      await fn();
    } catch {
      r.errors++;
    }
  };

  try {
    r.errors += await retryPaddleCancellations(deadline, batch);
    // Finish committed deletions whose related-data cleanup was interrupted.
    for (let after: string | null = null; timeLeft();) {
      const page = await pendingProjectDeletions(after, batch);
      if (!page.length) break;
      after = page[page.length - 1].key;
      for (const job of page) {
        if (!timeLeft()) break;
        await each(() => retryProjectDeletion(job.projectId));
      }
    }
    // 1. Room canvases whose room has closed.
    for (let after: Types.ObjectId | null = null; timeLeft();) {
      const page: {
        _id: Types.ObjectId;
        roomId: Types.ObjectId;
        updatedAt: Date;
        deletedAt: Date | null;
      }[] = await Project.find({
        roomId: trusted({ $type: "objectId" }),
        archivedAt: null,
        roomClosedAt: null,
        ...(after ? { _id: trusted({ $gt: after }) } : {}),
      })
        .sort({ _id: 1 })
        .limit(batch)
        .select({ roomId: 1, updatedAt: 1, deletedAt: 1 })
        .lean<
          { _id: Types.ObjectId; roomId: Types.ObjectId; updatedAt: Date; deletedAt: Date | null }[]
        >();
      if (page.length === 0) break;
      after = page[page.length - 1]._id;
      const roomIds = [...new Set(page.map((p) => p.roomId.toString()))];
      const open = new Set(
        (
          await Room.find({ _id: trusted({ $in: roomIds }) })
            .select({ _id: 1 })
            .lean()
        ).map((x) => String(x._id)),
      );
      for (const p of page) {
        if (open.has(p.roomId.toString()) || !timeLeft()) continue;
        await each(async () => {
          const content = await roomCanvasCleanupStatus(p._id);
          if (content === "preserve") return; // No closing/packing/deletion of uncertain content.
          if (content === "empty") {
            // Nobody drew on it. Left a day after its last touch, then only if untouched
            // since it was read (same `updatedAt`), so a canvas someone just opened stays.
            const touched = Math.max(p.updatedAt.getTime(), epoch);
            if (touched >= now.getTime() - EMPTY_GRACE_MS) return;
            if (await deleteProjectForGood({ _id: p._id, updatedAt: p.updatedAt }, "empty-room"))
              r.emptyCanvasesDeleted++;
            return;
          }
          await Project.updateOne(
            { _id: p._id, roomClosedAt: null },
            { $set: { roomClosedAt: now } },
            { timestamps: false },
          );
          r.canvasesClosed++;
        });
      }
    }

    // 2. Closed room canvases quiet for a month: cold storage.
    const quietSince = new Date(now.getTime() - QUIET_BEFORE_PACKING_MS);
    // Nothing is quiet for a month until a month after the rules started.
    const packing = quietSince.getTime() > epoch;
    for (let after: Types.ObjectId | null = null; packing && timeLeft();) {
      const page: { _id: Types.ObjectId; updatedAt: Date }[] = await Project.find({
        roomId: trusted({ $type: "objectId" }),
        archivedAt: null,
        roomClosedAt: trusted({ $type: "date" }),
        updatedAt: trusted({ $lt: quietSince }),
        ...(after ? { _id: trusted({ $gt: after }) } : {}),
      })
        .sort({ _id: 1 })
        .limit(batch)
        .select({ updatedAt: 1 })
        .lean();
      if (page.length === 0) break;
      after = page[page.length - 1]._id;
      for (const p of page) {
        if (!timeLeft()) break;
        await each(async () => {
          if ((await canvasCleanupStatus(p._id)) === "preserve") return;
          if (packed(await archiveRoomCanvas(p._id))) r.roomCanvasesPacked++;
          // Marked even when there was nothing to gain, so it isn't read again daily.
          await Project.updateOne(
            { _id: p._id, updatedAt: p.updatedAt },
            { $set: { archivedAt: now } },
            { timestamps: false },
          );
        });
      }
    }

    // 3. Solo canvases quiet for a month. Each one is marked packed (or, if a save won the
    // race, is no longer quiet), so it drops out; one that failed is skipped by id.
    const failed: Types.ObjectId[] = [];
    while (packing && timeLeft()) {
      const page = (await quietSoloCanvasIds({ quietSince, exclude: failed, limit: batch })).map(
        (_id) => ({ _id }),
      );
      if (page.length === 0 || failed.length > batch) break;
      for (const d of page) {
        if (!timeLeft()) break;
        const before = r.errors;
        await each(async () => {
          if ((await canvasCleanupStatus(d._id)) === "preserve") {
            failed.push(d._id); // Skip this pass without writing a packed marker or spinning.
            return;
          }
          if (packed(await repackSoloCanvas(d._id, now))) r.soloCanvasesPacked++;
        });
        if (r.errors > before) failed.push(d._id);
      }
    }

    // 4. The trash after 30 days.
    const trashBefore = new Date(now.getTime() - TRASH_KEEP_MS);
    // Trashed before the rules started: counts from that day.
    const purging = trashBefore.getTime() > epoch;
    for (let after: Types.ObjectId | null = null; purging && timeLeft();) {
      const page: { _id: Types.ObjectId }[] = await Project.find({
        deletedAt: trusted({ $type: "date", $lt: trashBefore }),
        ...(after ? { _id: trusted({ $gt: after }) } : {}),
      })
        .sort({ _id: 1 })
        .limit(batch)
        .select({ _id: 1 })
        .lean();
      if (page.length === 0) break;
      after = page[page.length - 1]._id;
      for (const p of page) {
        if (!timeLeft()) break;
        await each(async () => {
          // Still in the trash and still old (not restored meanwhile).
          // Malformed/unsupported artwork requires recovery, never automatic deletion.
          if ((await canvasCleanupStatus(p._id)) === "preserve") return;
          if (
            await deleteProjectForGood(
              {
                _id: p._id,
                deletedAt: trusted({ $type: "date", $lt: trashBefore }),
              },
              "trash",
            )
          ) {
            r.trashDeleted++;
          }
        });
      }
    }

    // 5. Reminder emails.
    if (timeLeft()) {
      await each(async () => {
        const sent = await sendRoomReminders(now, deadline);
        r.remindersSent += sent.reminders;
        r.emailsSent += sent.emails;
      });
    }
    r.done = timeLeft();
  } finally {
    r.ms = Date.now() - started;
    await Job.updateOne(
      { _id: JOB_ID, leaseUntil },
      { $set: { leaseUntil: new Date(0), lastRunAt: now, lastResult: r } },
    ).catch(() => {});
  }
  return r;
}

/** Returns this acquisition's expiry, or null while another run holds the lease. */
async function takeLease(): Promise<Date | null> {
  try {
    const got = await Job.findOneAndUpdate(
      { _id: JOB_ID, leaseUntil: trusted({ $lt: new Date() }) },
      { $set: { leaseUntil: new Date(Date.now() + LEASE_MS) } },
      { upsert: true, returnDocument: "after" },
    ).lean();
    return got?.leaseUntil ?? null;
  } catch (err) {
    if ((err as { code?: number }).code === 11000) return null; // held: the upsert collided
    throw err;
  }
}
