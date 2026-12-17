import "server-only";
import { trusted, Types } from "mongoose";
import { connectDB } from "@/lib/db/connect";
import { Room } from "@/models/Room";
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
