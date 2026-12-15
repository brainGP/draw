import "server-only";
import { trusted, Types } from "mongoose";
import { emailTransport } from "@/lib/email/send";
import { reminderEmail, type ReminderItem } from "@/lib/email/templates";
import { unsubscribeToken } from "@/lib/email/unsubscribe";
import { LOBBY_IDLE_MS } from "@/lib/rooms/constants";
import { spanLabel } from "@/lib/rooms/reminders";
import { siteUrl } from "@/lib/site/url";
import { Reminder } from "@/models/Reminder";
import { Room } from "@/models/Room";
import { User } from "@/models/User";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
/** A waiting room with friends in it, quiet this long: its host hears about it. */
export const WAITING_NUDGE_AFTER_MS = HOUR;
/** A started room this close to closing (quiet for 23 days): everyone in it hears about it. */
export const QUIET_NUDGE_BEFORE_MS = 7 * DAY;
/** At most one reminder email per person in this long. */
const ONE_A_DAY_MS = 20 * HOUR;
const MAX_ROOMS = 2_000;

type LeanRoom = {
  _id: Types.ObjectId;
  name: string;
  code: string;
  status: string;
  hostId: Types.ObjectId;
  participants: { userId: Types.ObjectId }[];
  expiresAt: Date;
};

/**
 * Emails people about rooms that are about to close with nothing happening: a host whose
 * friends are in the waiting room, and everyone in a started room that went quiet. One email
 * per person (all their rooms together), at most one a day, each room and kind only once,
 * never to someone who turned these off. Does nothing while email isn't set up.
 */
export async function sendRoomReminders(now: Date, deadline: number) {
  const out = { reminders: 0, emails: 0 };
  const transport = emailTransport();
  if (!transport) return out;
  const t = now.getTime();
  const fields = { name: 1, code: 1, status: 1, hostId: 1, "participants.userId": 1, expiresAt: 1 };
  const [waiting, quiet] = await Promise.all([
    Room.find({
      status: "lobby",
      expiresAt: trusted({ $gt: now, $lte: new Date(t + LOBBY_IDLE_MS - WAITING_NUDGE_AFTER_MS) }),
      "participants.1": trusted({ $exists: true }),
    })
      .select(fields)
      .limit(MAX_ROOMS)
      .lean<LeanRoom[]>(),
    Room.find({
      status: trusted({ $in: ["live", "paused"] }),
      expiresAt: trusted({ $gt: now, $lte: new Date(t + QUIET_NUDGE_BEFORE_MS) }),
    })
      .select(fields)
      .limit(MAX_ROOMS)
      .lean<LeanRoom[]>(),
  ]);

  // Who should hear about what: reminder id → (person, line in the email).
  const due = new Map<string, { userId: string; item: ReminderItem }>();
  const closesIn = (r: LeanRoom) => spanLabel(r.expiresAt.getTime() - t);
  for (const r of waiting) {
    const host = r.hostId.toString();
    due.set(`waiting:${r._id}:${host}`, {
      userId: host,
      item: {
        kind: "waiting",
        roomName: r.name,
        code: r.code,
        others: r.participants.length - 1,
        closesIn: closesIn(r),
      },
    });
  }
  for (const r of quiet) {
    for (const p of r.participants) {
      const uid = p.userId.toString();
      due.set(`quiet:${r._id}:${uid}`, {
        userId: uid,
        item: { kind: "quiet", roomName: r.name, code: r.code, closesIn: closesIn(r) },
      });
    }
  }
  if (due.size === 0) return out;

  // Not twice for the same room and kind; not more than once a day.
  const sent = new Set(
    (
      await Reminder.find({ _id: trusted({ $in: [...due.keys()] }) })
        .select({ _id: 1 })
        .lean()
    ).map((x) => String(x._id)),
  );
  const people = new Map<string, { ids: string[]; items: ReminderItem[] }>();
  for (const [id, d] of due) {
    if (sent.has(id)) continue;
    const p = people.get(d.userId) ?? { ids: [], items: [] };
    p.ids.push(id);
    p.items.push(d.item);
    people.set(d.userId, p);
  }
  if (people.size === 0) return out;
  const today = new Set(
    (
      await Reminder.find({
        _id: trusted({ $in: [...people.keys()].map((u) => `day:${u}`) }),
        sentAt: trusted({ $gt: new Date(t - ONE_A_DAY_MS) }),
      })
        .select({ _id: 1 })
        .lean()
    ).map((x) => String(x._id).slice(4)),
  );
  const users = await User.find({
    _id: trusted({
      $in: [...people.keys()].filter((u) => !today.has(u)).map((u) => new Types.ObjectId(u)),
    }),
    emailReminders: trusted({ $ne: false }),
  })
    .select({ email: 1 })
    .lean<{ _id: Types.ObjectId; email: string }[]>();

  const site = siteUrl();
  for (const u of users) {
    if (Date.now() >= deadline) break;
    const uid = u._id.toString();
    const p = people.get(uid)!;
    const marks = [...p.ids, `day:${uid}`];
    // Marked first: a send that fails is un-marked and tried again next time; one that
    // crashes half-way is never sent twice.
    await Reminder.bulkWrite(
      marks.map((_id) => ({
        updateOne: { filter: { _id }, update: { $set: { sentAt: now } }, upsert: true },
      })),
    );
    const unsubscribe = new URL("/api/email/unsubscribe", site);
    unsubscribe.searchParams.set("u", uid);
    unsubscribe.searchParams.set("t", unsubscribeToken(uid));
    const { subject, text, html } = reminderEmail(p.items, site, unsubscribe.toString());
    try {
      await transport.send({
        to: u.email,
        subject,
        text,
        html,
        headers: {
          "List-Unsubscribe": `<${unsubscribe}>`,
          "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
        },
      });
      out.emails++;
      out.reminders += p.items.length;
    } catch {
      await Reminder.deleteMany({ _id: trusted({ $in: marks }) }).catch(() => {});
    }
  }
  return out;
}
