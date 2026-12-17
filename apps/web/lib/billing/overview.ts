import "server-only";
import { trusted, Types } from "mongoose";
import { connectDB } from "@/lib/db/connect";
import { Room } from "@/models/Room";
import { Subscription } from "@/models/Subscription";
import { User } from "@/models/User";
import { entitlementClock } from "./clock";
import { entitlementsFor, type BillingSnapshot, type Entitlements } from "./entitlements";

/**
 * What the plan page shows: the person's plan and how much of each counted allowance they
 * use. Read-only: it never takes the owner gate and writes nothing, so it can't race a plan
 * change or an addition. The numbers are a snapshot for display; every addition still
 * decides on its own (lib/billing/gate.ts).
 *
 * Counted the same way as the limits are enforced: canvases from `User.projectCount`
 * (lib/projects/service.ts), open rooms as rooms they host that haven't ended or expired
 * (lib/rooms/service.ts, assertCanHostAnother). Collaborators and layers are limits per
 * canvas, so there is no single number to show for them.
 */
export type PlanOverview = Entitlements & {
  usage: { projects: number; openRooms: number };
};

/** The person's plan and usage now, or null when the account doesn't exist. */
export async function getPlanOverview(userId: string): Promise<PlanOverview | null> {
  if (!/^[a-f0-9]{24}$/i.test(userId)) return null;
  await connectDB();
  const id = new Types.ObjectId(userId);
  const now = entitlementClock.now();
  const [user, openRooms] = await Promise.all([
    User.findById(id)
      .select({ billing: 1, projectCount: 1 })
      .lean<{ billing?: BillingSnapshot; projectCount?: number }>(),
    Room.countDocuments({
      hostId: id,
      status: trusted({ $ne: "ended" }),
      expiresAt: trusted({ $gt: now }),
    }),
  ]);
  if (!user) return null;
  return {
    ...entitlementsFor(user.billing, now),
    usage: { projects: user.projectCount ?? 0, openRooms },
  };
}

/** A Paddle subscription that gives Pro now: what the plan page and the billing routes need. */
export type PaddleProSubscription = {
  /** Paddle's subscription id (sub_…). */
  externalId: string;
  /** `canceled`: it won't renew, and Pro ends at `endsAt`. */
  status: "active" | "canceled";
  endsAt: Date;
};

/**
 * The person's Paddle subscription that gives Pro now (stage C3, step 3), the one ending last
 * when there are several, or null. Read-only, like the overview.
 */
export async function paddleProSubscription(userId: string): Promise<PaddleProSubscription | null> {
  if (!/^[a-f0-9]{24}$/i.test(userId)) return null;
  await connectDB();
  const now = entitlementClock.now();
  const row = await Subscription.findOne({
    userId: new Types.ObjectId(userId),
    provider: "paddle",
    status: trusted({ $in: ["active", "canceled"] }),
    startsAt: trusted({ $lte: now }),
    endsAt: trusted({ $gt: now }),
  })
    .sort({ endsAt: -1 })
    .select({ externalId: 1, status: 1, endsAt: 1 })
    .lean<PaddleProSubscription>();
  return row ? { externalId: row.externalId, status: row.status, endsAt: row.endsAt } : null;
}

/** Management remains available after local expiry/revocation while cancellation is retried. */
export async function paddleManagementSubscription(userId: string) {
  if (!/^[a-f0-9]{24}$/i.test(userId)) return null;
  await connectDB();
  return Subscription.findOne({ userId: new Types.ObjectId(userId), provider: "paddle" })
    .sort({ providerCanceledAt: 1, updatedAt: -1 })
    .select({ externalId: 1, providerCanceledAt: 1 })
    .lean();
}
