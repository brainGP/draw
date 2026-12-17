import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Types } from "mongoose";
import { entitlementClock } from "@/lib/billing/clock";
import { setBillingSnapshot } from "@/lib/billing/gate";
import { getPlanOverview } from "@/lib/billing/overview";
import { FREE_LIMITS, PRO_LIMITS } from "@/lib/billing/plans";
import { Room } from "@/models/Room";
import { User } from "@/models/User";
import { makeUser, startReplSet } from "./helpers/replset";

/**
 * The plan page's data (stage C3, step 1): the plan and the counted usage, read-only. Usage is
 * counted the way the limits are enforced, so the page never disagrees with a refusal.
 */
let env: Awaited<ReturnType<typeof startReplSet>>;
beforeAll(async () => {
  env = await startReplSet("drawtogether_plan_overview_test");
}, 120_000);
afterAll(async () => {
  await env?.stop();
});
beforeEach(async () => {
  await env.reset();
  vi.restoreAllMocks();
});

const DAY = 24 * 60 * 60 * 1000;
let n = 0;
async function room(hostId: string, extra: Record<string, unknown> = {}) {
  n++;
  await Room.create({
    code: `PLAN${String(n).padStart(4, "0")}`,
    name: `Room ${n}`,
    hostId: new Types.ObjectId(hostId),
    mode: "shared",
    settings: { canvasWidth: 1920, canvasHeight: 1080 },
    expiresAt: new Date(Date.now() + DAY),
    ...extra,
  });
}

describe("getPlanOverview", () => {
  it("shows Free with the canvas count and only open, unexpired rooms this person hosts", async () => {
    const ada = await makeUser("Ada", 7);
    const bob = await makeUser("Bob");
    await room(ada);
    await room(ada, { status: "live" });
    await room(ada, { status: "ended" });
    await room(ada, { expiresAt: new Date(Date.now() - DAY) });
    await room(bob);

    expect(await getPlanOverview(ada)).toEqual({
      pro: false,
      proUntil: null,
      limits: FREE_LIMITS,
      usage: { projects: 7, openRooms: 2 },
    });
  });

  it("shows Pro and when it ends", async () => {
    const ada = await makeUser("Ada");
    const until = new Date(Date.now() + 30 * DAY);
    await setBillingSnapshot(new Types.ObjectId(ada), { plan: "pro_3m", proUntil: until });

    const o = await getPlanOverview(ada);
    expect(o).toMatchObject({ pro: true, limits: PRO_LIMITS });
    expect(o?.proUntil?.getTime()).toBe(until.getTime());
  });

  it("shows Free once Pro has run out, judged by the entitlement clock", async () => {
    const ada = await makeUser("Ada");
    const until = new Date(Date.now() + DAY);
    await setBillingSnapshot(new Types.ObjectId(ada), { plan: "pro_monthly", proUntil: until });
    vi.spyOn(entitlementClock, "now").mockReturnValue(until);

    expect(await getPlanOverview(ada)).toMatchObject({
      pro: false,
      proUntil: null,
      limits: FREE_LIMITS,
    });
  });

  it("writes nothing: the owner gate is not taken", async () => {
    const ada = await makeUser("Ada");
    const before = await User.findById(ada).lean();
    await getPlanOverview(ada);
    expect(await User.findById(ada).lean()).toEqual(before);
  });

  it("returns null for a missing account or a malformed id", async () => {
    expect(await getPlanOverview(new Types.ObjectId().toString())).toBeNull();
    expect(await getPlanOverview("not-an-id")).toBeNull();
    expect(await getPlanOverview('{"$ne":null}')).toBeNull();
  });
});
