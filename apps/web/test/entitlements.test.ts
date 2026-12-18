import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import mongoose, { trusted, Types } from "mongoose";
import { ApiError } from "@/lib/api/errors";
import type { CurrentUser } from "@/lib/auth/session";
import type { LeanRoom } from "@/lib/rooms/service";
import { entitlementClock } from "@/lib/billing/clock";
import { entitlementsFor, hasPro, type BillingSnapshot } from "@/lib/billing/entitlements";
import { FREE_LIMITS, PRO_LIMITS } from "@/lib/billing/plans";
import { TRASH_KEEP_DAYS } from "@/lib/projects/constants";
import { canvasLimitHint, restoreBlockedMessage } from "@/lib/projects/quota-copy";
import { ROOM_MAX_PARTICIPANTS } from "@/lib/rooms/constants";
import { Project } from "@/models/Project";
import { Room } from "@/models/Room";
import { User } from "@/models/User";
import { makeUser, startReplSet } from "./helpers/replset";

/**
 * Stage C1: plan limits and the owner gate, against an isolated replica set (transactions
 * need one). Covers the pure plan decision, concurrent additions at each plan's limit,
 * additions racing plan changes in both orders (forced with a held transaction, so the
 * interleaving is deterministic), downgrades that keep content, transaction retries, room
 * code collisions, and that nothing the browser sends can choose the plan.
 */
const currentUser = vi.hoisted(() => ({ value: null as CurrentUser | null }));
vi.mock("@/lib/auth/session", () => ({
  getCurrentUser: async () => currentUser.value,
  requireUser: async () => currentUser.value,
}));
vi.mock("next/server", async (orig) => ({
  ...(await orig<typeof import("next/server")>()),
  connection: async () => {},
}));
// Lets a test force room-code collisions; otherwise the real generator.
const codes = vi.hoisted(() => ({ queue: [] as string[] }));
vi.mock("@/lib/rooms/codes", async (orig) => {
  const real = await orig<typeof import("@/lib/rooms/codes")>();
  return {
    ...real,
    generateRoomCode: () => codes.queue.shift() ?? real.generateRoomCode(),
  };
});

// Counts transaction attempts made through inTransaction (room creation, "play again", the
// billing writes in these tests): a retried callback counts again. Behaviour is unchanged.
const txn = vi.hoisted(() => ({ attempts: 0 }));
vi.mock("@/lib/projects/service", async (orig) => {
  const real = await orig<typeof import("@/lib/projects/service")>();
  return {
    ...real,
    inTransaction: <T>(fn: (s: import("mongoose").ClientSession) => Promise<T>) =>
      real.inTransaction((session) => {
        txn.attempts++;
        return fn(session);
      }),
  };
});

const { gateOwner, proAt, setBillingSnapshot } = await import("@/lib/billing/gate");
const { createRoom, getRoom, isCodeCollision, joinRoom, keepRoomOpen, roomAction } =
  await import("@/lib/rooms/service");
const { TRASH_KEEP_MS } = await import("@/lib/maintenance/run");
const {
  addRoomCollaborator,
  createProject,
  deleteProject,
  getQuota,
  inTransaction,
  restoreProject,
} = await import("@/lib/projects/service");
const roomsRoute = await import("@/app/api/rooms/route");
const projectsRoute = await import("@/app/api/projects/route");

let env: Awaited<ReturnType<typeof startReplSet>>;
beforeAll(async () => {
  env = await startReplSet("drawtogether_entitlements_test");
}, 120_000);
afterAll(async () => {
  await env?.stop();
});
beforeEach(async () => {
  await env.reset();
  codes.queue = [];
  txn.attempts = 0;
  currentUser.value = null;
});
afterEach(() => {
  currentUser.value = null;
  vi.restoreAllMocks();
});

const DAY = 24 * 60 * 60 * 1000;
const later = () => new Date(Date.now() + 30 * DAY);
const earlier = () => new Date(Date.now() - DAY);

async function person(name: string, projectCount = 0): Promise<CurrentUser> {
  const id = await makeUser(name, projectCount);
  return { id, name, email: `${name.toLowerCase()}@example.com`, image: null, username: null };
}
const oid = (u: CurrentUser) => new Types.ObjectId(u.id);
async function makePro(u: CurrentUser, proUntil = later()) {
  await setBillingSnapshot(oid(u), { plan: "pro_monthly", proUntil });
}
const openRooms = (u: CurrentUser) =>
  Room.countDocuments({
    hostId: oid(u),
    status: trusted({ $ne: "ended" }),
    expiresAt: trusted({ $gt: new Date() }),
  });
const newRoom = (u: CurrentUser) => createRoom(u, { mode: "shared" });
const projectInput = (name = "Canvas") => ({ name, canvasWidth: 1920, canvasHeight: 1080 });

async function apiError(p: Promise<unknown>): Promise<ApiError> {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(ApiError);
  return err as ApiError;
}
function settle<T>(results: PromiseSettledResult<T>[]) {
  const ok = results.filter((r) => r.status === "fulfilled");
  const failed = (results.filter((r) => r.status === "rejected") as PromiseRejectedResult[]).map(
    (r) => r.reason as unknown,
  );
  return { ok, failed };
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/* ------------------------------------------------------------- pure decision */

describe("entitlementsFor / hasPro (pure)", () => {
  const now = new Date("2026-12-16T12:00:00.000Z");

  it("treats missing, empty and free billing as Free", () => {
    for (const b of [undefined, null, {}, { plan: "free" }, { plan: "free", proUntil: later() }]) {
      expect(hasPro(b, now)).toBe(false);
      expect(entitlementsFor(b, now)).toEqual({ pro: false, proUntil: null, limits: FREE_LIMITS });
    }
  });

  it("gives Pro only for a paid plan with proUntil strictly after now", () => {
    const until = new Date(now.getTime() + 1);
    expect(entitlementsFor({ plan: "pro_monthly", proUntil: until }, now)).toEqual({
      pro: true,
      proUntil: until,
      limits: PRO_LIMITS,
    });
    // Only a real Date counts (approved fix-up M1): the same moment as a string is Free.
    expect(hasPro({ plan: "pro_3m", proUntil: until }, now)).toBe(true);
    expect(hasPro({ plan: "pro_3m", proUntil: until.toISOString() }, now)).toBe(false);
    expect(hasPro({ plan: "pro_monthly", proUntil: now }, now)).toBe(false); // ends exactly now
    expect(hasPro({ plan: "pro_monthly", proUntil: new Date(now.getTime() - 1) }, now)).toBe(false);
  });

  it("fails closed on unknown plans and malformed dates", () => {
    for (const b of [
      { plan: "pro_monthly" },
      { plan: "pro_monthly", proUntil: null },
      { plan: "pro_monthly", proUntil: "not a date" },
      { plan: "pro_monthly", proUntil: Number.NaN },
      { plan: "pro", proUntil: later() },
      { plan: "PRO_MONTHLY", proUntil: later() },
      { plan: 1 as unknown as string, proUntil: later() },
    ]) {
      expect(hasPro(b, now)).toBe(false);
    }
  });

  it("is deterministic for a given snapshot and moment", () => {
    const b = { plan: "pro_3m", proUntil: new Date(now.getTime() + DAY) };
    const first = entitlementsFor(b, now);
    for (let i = 0; i < 5; i++) expect(entitlementsFor(b, now)).toEqual(first);
    expect(entitlementsFor(b, new Date(now.getTime() + 2 * DAY)).pro).toBe(false);
  });

  it("enforces the approved Free and Pro catalog; participants are not a plan limit", () => {
    expect(PRO_LIMITS.layers).toBe(64);
    expect(FREE_LIMITS).toEqual({ projects: 20, openRooms: 2, collaborators: 10, layers: 32 });
    expect(PRO_LIMITS).toMatchObject({ projects: 300, openRooms: 15, collaborators: 50 });
  });
});

describe("proAt (database filter) agrees with hasPro", () => {
  it("matches exactly the users hasPro calls Pro", async () => {
    const now = new Date();
    const cases = [
      undefined,
      { plan: "free", proUntil: later() },
      { plan: "pro_monthly", proUntil: later() },
      { plan: "pro_3m", proUntil: later() },
      { plan: "pro_monthly", proUntil: earlier() },
      { plan: "pro_monthly", proUntil: null },
    ];
    for (const [i, billing] of cases.entries()) {
      // Stored as-is (no schema casting), like a row written by any earlier version.
      const { insertedId } = await User.collection.insertOne({
        name: `U${i}`,
        email: `u${i}@example.com`,
        ...(billing ? { billing } : {}),
      });
      const viaQuery = !!(await User.exists({ _id: insertedId, ...proAt(now) }));
      expect(viaQuery, `case ${i}`).toBe(hasPro(billing, now));
    }
  });
});

/* ------------------------------------------------------------------ the gate */

describe("gateOwner", () => {
  it("refuses to run outside a transaction", async () => {
    const ada = await person("Ada");
    const session = await mongoose.startSession();
    try {
      await expect(gateOwner(oid(ada), session)).rejects.toThrow(/inside a transaction/);
    } finally {
      await session.endSession();
    }
  });

  it("returns null for a user that doesn't exist, and reads the stored plan otherwise", async () => {
    const ada = await person("Ada");
    await makePro(ada);
    const [missing, found] = await inTransaction(async (session) => [
      await gateOwner(new Types.ObjectId(), session),
      await gateOwner(oid(ada), session),
    ]);
    expect(missing).toBeNull();
    expect(found?.pro).toBe(true);
    expect(found?.limits).toBe(PRO_LIMITS);
  });
});

/* --------------------------------------------------------------------- rooms */

describe("open rooms per host", () => {
  it(`Free: ${FREE_LIMITS.openRooms} at once, even under heavy concurrency`, async () => {
    const ada = await person("Ada");
    const { ok, failed } = settle(
      await Promise.allSettled(Array.from({ length: 12 }, () => newRoom(ada))),
    );
    expect(ok).toHaveLength(FREE_LIMITS.openRooms);
    expect(failed).toHaveLength(12 - FREE_LIMITS.openRooms);
    for (const e of failed) expect((e as ApiError).status).toBe(409);
    expect(await openRooms(ada)).toBe(FREE_LIMITS.openRooms);
  });

  it(`Pro: ${PRO_LIMITS.openRooms} at once, even under heavy concurrency`, async () => {
    const ada = await person("Ada");
    await makePro(ada);
    const { ok, failed } = settle(
      await Promise.allSettled(Array.from({ length: 22 }, () => newRoom(ada))),
    );
    expect(ok).toHaveLength(PRO_LIMITS.openRooms);
    expect(failed).toHaveLength(22 - PRO_LIMITS.openRooms);
    for (const e of failed) expect((e as ApiError).status).toBe(409);
    expect(await openRooms(ada)).toBe(PRO_LIMITS.openRooms);
  });

  it("limits each host separately", async () => {
    const [ada, bob] = await Promise.all([person("Ada"), person("Bob")]);
    await makePro(bob);
    await Promise.allSettled([
      ...Array.from({ length: 8 }, () => newRoom(ada)),
      ...Array.from({ length: 18 }, () => newRoom(bob)),
    ]);
    expect(await openRooms(ada)).toBe(FREE_LIMITS.openRooms);
    expect(await openRooms(bob)).toBe(PRO_LIMITS.openRooms);
  });

  it("downgrade keeps every open room but blocks new ones until under the Free limit", async () => {
    const ada = await person("Ada");
    await makePro(ada);
    const made = [];
    for (let i = 0; i < 8; i++) made.push(await newRoom(ada));
    await setBillingSnapshot(oid(ada), { plan: "free", proUntil: null });

    expect(await openRooms(ada)).toBe(8); // nothing ended, nothing deleted
    const err = await apiError(newRoom(ada));
    expect(err.status).toBe(409);
    expect(err.message).toContain(`${FREE_LIMITS.openRooms} open rooms`);
    // Existing rooms still work: the host can change settings and end them.
    await roomAction(ada, made[0].id, { action: "settings", name: "Still mine" });
    expect((await Room.findById(made[0].id).lean())?.name).toBe("Still mine");

    for (const r of made.slice(0, 8 - FREE_LIMITS.openRooms))
      await roomAction(ada, r.id, { action: "end" });
    expect(await openRooms(ada)).toBe(FREE_LIMITS.openRooms);
    await apiError(newRoom(ada)); // At the Free limit
    await roomAction(ada, made[8 - FREE_LIMITS.openRooms].id, { action: "end" });
    await newRoom(ada); // Below the Free limit: one more fits
    expect(await openRooms(ada)).toBe(FREE_LIMITS.openRooms);
  });

  it("Pro that ran out by time counts as Free (no write needed)", async () => {
    const ada = await person("Ada");
    await makePro(ada, earlier());
    for (let i = 0; i < FREE_LIMITS.openRooms; i++) await newRoom(ada);
    expect((await apiError(newRoom(ada))).status).toBe(409);
  });

  it("ended and expired rooms don't count", async () => {
    const ada = await person("Ada");
    const rooms = [];
    for (let i = 0; i < FREE_LIMITS.openRooms; i++) rooms.push(await newRoom(ada));
    await Room.updateOne({ _id: rooms[0].id }, { $set: { status: "ended" } });
    await Room.updateOne(
      { _id: rooms[1].id },
      { $set: { expiresAt: new Date(Date.now() - 1000) } },
    );
    await newRoom(ada);
    await newRoom(ada);
    expect((await apiError(newRoom(ada))).status).toBe(409);
  });

  it("'play again' reopens a room only within the host's limit", async () => {
    const ada = await person("Ada");
    const first = await newRoom(ada);
    for (let i = 1; i < FREE_LIMITS.openRooms; i++) await newRoom(ada);
    await Room.updateOne({ _id: first.id }, { $set: { status: "ended" } });
    await newRoom(ada); // Back at the Free limit
    const err = await apiError(roomAction(ada, first.id, { action: "again" }));
    expect(err.status).toBe(409);
    expect((await Room.findById(first.id).lean())?.status).toBe("ended");

    await makePro(ada);
    const again = await roomAction(ada, first.id, { action: "again" });
    expect(again.status).toBe("lobby");
    expect(await openRooms(ada)).toBe(FREE_LIMITS.openRooms + 1);
  });

  it("a creation waits for an uncommitted downgrade, then sees it (forced interleaving)", async () => {
    const ada = await person("Ada");
    await makePro(ada);
    for (let i = 0; i < FREE_LIMITS.openRooms; i++) await newRoom(ada);

    // The downgrade holds the owner's document in an open transaction.
    const session = await mongoose.startSession();
    try {
      session.startTransaction();
      await setBillingSnapshot(oid(ada), { plan: "free", proUntil: null }, session);
      txn.attempts = 0;
      const decisions = vi.spyOn(entitlementClock, "now");
      const create = newRoom(ada).then(
        (r) => ({ ok: true as const, r }),
        (e: unknown) => ({ ok: false as const, e }),
      );
      await sleep(400);
      // Blocked on the gate: it could not commit a room with the old (Pro) plan.
      expect(await openRooms(ada)).toBe(FREE_LIMITS.openRooms);
      // Evidence it really ran and conflicted: attempts were made, none got past the gate
      // write to a decision while the downgrade was uncommitted.
      expect(txn.attempts).toBeGreaterThanOrEqual(1);
      expect(decisions).not.toHaveBeenCalled();
      await session.commitTransaction();
      const result = await create;
      expect(result.ok).toBe(false); // retried on a fresh snapshot: now Free, at the limit
      expect(((result as { e: unknown }).e as ApiError).status).toBe(409);
      expect(txn.attempts).toBeGreaterThanOrEqual(2); // at least one retry
      expect(decisions).toHaveBeenCalledTimes(1); // one decision, made after the downgrade
    } finally {
      await session.endSession();
    }
    expect(await openRooms(ada)).toBe(FREE_LIMITS.openRooms);
  });

  it("a downgrade waits for an uncommitted creation; the room stays (forced interleaving)", async () => {
    const ada = await person("Ada");
    await makePro(ada);
    for (let i = 0; i < FREE_LIMITS.openRooms; i++) await newRoom(ada);

    // A creation in flight: gate taken, room inserted, not committed yet.
    const session = await mongoose.startSession();
    let downgrade: Promise<unknown> | undefined;
    try {
      session.startTransaction();
      const plan = await gateOwner(oid(ada), session);
      expect(plan?.pro).toBe(true);
      await Room.create(
        [
          {
            code: "HELD0001",
            name: "In flight",
            hostId: oid(ada),
            mode: "shared",
            settings: { canvasWidth: 1920, canvasHeight: 1080 },
            participants: [
              { userId: oid(ada), name: "Ada", color: "#000000", joinedAt: new Date() },
            ],
            expiresAt: later(),
          },
        ],
        { session },
      );
      txn.attempts = 0;
      downgrade = inTransaction((s) =>
        setBillingSnapshot(oid(ada), { plan: "free", proUntil: null }, s),
      );
      await sleep(400);
      const mid = await User.findById(ada.id).lean<{ billing?: { plan?: string } }>();
      expect(mid?.billing?.plan).toBe("pro_monthly"); // the downgrade hasn't committed
      expect(txn.attempts).toBeGreaterThanOrEqual(1); // it ran, and could not commit
      await session.commitTransaction();
      await downgrade;
      expect(txn.attempts).toBeGreaterThanOrEqual(2); // it was retried after the conflict
    } finally {
      await session.endSession();
    }
    const after = await User.findById(ada.id).lean<{ billing?: { plan?: string } }>();
    expect(after?.billing?.plan).toBe("free");
    expect(await openRooms(ada)).toBe(FREE_LIMITS.openRooms + 1); // kept, never removed
    expect((await apiError(newRoom(ada))).status).toBe(409);
  });

  it("random plan flips during a burst never let the count pass the Pro limit", async () => {
    const ada = await person("Ada");
    const flips = (async () => {
      for (let i = 0; i < 6; i++) {
        await inTransaction((s) =>
          setBillingSnapshot(
            oid(ada),
            i % 2 === 0 ? { plan: "pro_3m", proUntil: later() } : { plan: "free", proUntil: null },
            s,
          ),
        );
        await sleep(5);
      }
    })();
    const results = await Promise.allSettled(Array.from({ length: 25 }, () => newRoom(ada)));
    await flips;
    const { ok, failed } = settle(results);
    for (const e of failed) expect((e as ApiError).status).toBe(409);
    expect(ok.length).toBeGreaterThanOrEqual(FREE_LIMITS.openRooms);
    expect(ok.length).toBeLessThanOrEqual(PRO_LIMITS.openRooms);
    expect(await openRooms(ada)).toBe(ok.length);
  });

  it("retries a room-code collision in a fresh transaction without counting it twice", async () => {
    const ada = await person("Ada");
    const taken = await newRoom(ada);
    codes.queue = [taken.code.replace("-", ""), taken.code.replace("-", "")];
    const second = await newRoom(ada);
    expect(second.code).not.toBe(taken.code);
    expect(await Room.countDocuments({ hostId: oid(ada) })).toBe(2);
    expect(codes.queue).toHaveLength(0); // both collisions were tried
  });

  it("gives up after repeated collisions and writes nothing", async () => {
    const ada = await person("Ada");
    const taken = await newRoom(ada);
    codes.queue = Array.from({ length: 5 }, () => taken.code.replace("-", ""));
    const err = await apiError(newRoom(ada));
    expect(err.status).toBe(503);
    expect(await Room.countDocuments({ hostId: oid(ada) })).toBe(1);
  });

  it("only treats a duplicate room code as a collision", () => {
    expect(isCodeCollision({ code: 11000, keyPattern: { code: 1 } })).toBe(true);
    // No keyPattern: not known to be the code index, so not retried (approved fix-up L2).
    expect(isCodeCollision({ code: 11000 })).toBe(false);
    expect(isCodeCollision({ code: 11000, keyPattern: { email: 1 } })).toBe(false);
    expect(isCodeCollision({ code: 112 })).toBe(false); // WriteConflict: the helper retries it
    expect(isCodeCollision(new Error("boom"))).toBe(false);
    expect(isCodeCollision(null)).toBe(false);
  });
});

describe("room participants (unchanged CAS joins)", () => {
  it(`${ROOM_MAX_PARTICIPANTS} people at most, even when everyone joins at once`, async () => {
    const host = await person("Host");
    await makePro(host); // the plan doesn't change the room size
    const room = await newRoom(host);
    const guests = await Promise.all(
      Array.from({ length: ROOM_MAX_PARTICIPANTS }, (_, i) => person(`Guest${i}`)),
    );
    const { ok, failed } = settle(
      await Promise.allSettled(guests.map((g) => joinRoom(g, room.code))),
    );
    expect(ok).toHaveLength(ROOM_MAX_PARTICIPANTS - 1);
    expect(failed).toHaveLength(1);
    expect((failed[0] as ApiError).status).toBe(409);
    const stored = await Room.findById(room.id).lean();
    expect(stored?.participants).toHaveLength(ROOM_MAX_PARTICIPANTS);
    expect(new Set(stored?.participants.map((p) => p.userId.toString())).size).toBe(
      ROOM_MAX_PARTICIPANTS,
    );
  });
});

/* ------------------------------------------------------------------ projects */

describe("canvases per owner", () => {
  it(`Pro: up to ${PRO_LIMITS.projects}, exactly, under concurrency`, async () => {
    const ada = await person("Ada", PRO_LIMITS.projects - 5);
    await makePro(ada);
    const { ok, failed } = settle(
      await Promise.allSettled(
        Array.from({ length: 15 }, (_, i) => createProject(ada.id, projectInput(`P${i}`))),
      ),
    );
    expect(ok).toHaveLength(5);
    for (const e of failed) {
      expect((e as ApiError).code).toBe("PROJECT_LIMIT_REACHED");
      expect((e as ApiError).details).toEqual({
        limit: PRO_LIMITS.projects,
        used: PRO_LIMITS.projects,
      });
    }
    expect(await getQuota(ada.id)).toEqual({
      used: PRO_LIMITS.projects,
      limit: PRO_LIMITS.projects,
    });
  });

  it("downgrade keeps every canvas and only blocks new ones over the Free limit", async () => {
    const ada = await person("Ada");
    await makePro(ada);
    const mine = [];
    for (let i = 0; i < 3; i++) mine.push(await createProject(ada.id, projectInput(`Keep ${i}`)));
    await User.updateOne({ _id: ada.id }, { $set: { projectCount: 150 } }); // as if 150 made on Pro
    await setBillingSnapshot(oid(ada), { plan: "free", proUntil: null });

    expect(await getQuota(ada.id)).toEqual({ used: 150, limit: FREE_LIMITS.projects });
    const err = await apiError(createProject(ada.id, projectInput("Over")));
    expect(err.code).toBe("PROJECT_LIMIT_REACHED");
    expect(err.details).toEqual({ limit: FREE_LIMITS.projects, used: 150 });
    expect(err.message).toBe(
      "You have 150 canvases and your plan allows 20. They all stay, but a new one needs room: delete 131 canvases first.",
    );
    // Nothing removed or locked: every canvas is still there and still the owner's.
    expect(await Project.countDocuments({ ownerId: oid(ada), deletedAt: null })).toBe(3);
    // Deleting still works and frees a slot (149: still over, still blocked).
    await deleteProject(ada.id, mine[0].id);
    expect((await getQuota(ada.id)).used).toBe(149);
    // Restoring from "Recently deleted" adds a canvas back, so it waits for room too.
    expect((await apiError(restoreProject(ada.id, mine[0].id))).code).toBe("PROJECT_LIMIT_REACHED");
    expect(await Project.countDocuments({ _id: mine[0].id })).toBe(1); // still in the bin
  });

  it("Pro that ran out by time falls back to the Free limit", async () => {
    const ada = await person("Ada", FREE_LIMITS.projects);
    await makePro(ada, earlier());
    expect((await apiError(createProject(ada.id, projectInput()))).details).toEqual({
      limit: FREE_LIMITS.projects,
      used: FREE_LIMITS.projects,
    });
  });

  it("an upgrade lets the next canvas through", async () => {
    const ada = await person("Ada", FREE_LIMITS.projects);
    await apiError(createProject(ada.id, projectInput()));
    await makePro(ada);
    await createProject(ada.id, projectInput());
    expect(await getQuota(ada.id)).toEqual({
      used: FREE_LIMITS.projects + 1,
      limit: PRO_LIMITS.projects,
    });
  });

  it("a creation waits for an uncommitted downgrade, then sees it (forced interleaving)", async () => {
    const ada = await person("Ada", FREE_LIMITS.projects);
    await makePro(ada);
    const session = await mongoose.startSession();
    try {
      session.startTransaction();
      await setBillingSnapshot(oid(ada), { plan: "free", proUntil: null }, session);
      // Canvas slots decide in their conditional update; each attempt reads the clock once
      // just before it, so clock reads count attempts.
      const decisions = vi.spyOn(entitlementClock, "now");
      const create = createProject(ada.id, projectInput()).then(
        () => null,
        (e: unknown) => e,
      );
      await sleep(400);
      expect(await Project.countDocuments({ ownerId: oid(ada) })).toBe(0);
      expect(decisions.mock.calls.length).toBeGreaterThanOrEqual(1); // it ran and is blocked
      await session.commitTransaction();
      const err = await create;
      expect((err as ApiError).code).toBe("PROJECT_LIMIT_REACHED");
      expect(decisions.mock.calls.length).toBeGreaterThanOrEqual(2); // retried after the conflict
    } finally {
      await session.endSession();
    }
    expect((await getQuota(ada.id)).used).toBe(FREE_LIMITS.projects);
  });
});

/* ------------------------------------------------------------- collaborators */

describe("room canvas collaborators", () => {
  async function canvasWith(owner: CurrentUser, count: number) {
    const p = await createProject(owner.id, projectInput());
    const collaborators = Array.from({ length: count }, () => ({
      userId: new Types.ObjectId(),
      role: "viewer",
      addedBy: oid(owner),
      addedAt: new Date(),
    }));
    await Project.updateOne({ _id: p.id }, { $set: { collaborators } });
    return new Types.ObjectId(p.id);
  }

  it("never goes past the cap when many people are added at once", async () => {
    const ada = await person("Ada");
    const id = await canvasWith(ada, FREE_LIMITS.collaborators - 2);
    const { ok, failed } = settle(
      await Promise.allSettled(
        Array.from({ length: 6 }, () =>
          addRoomCollaborator(id, new Types.ObjectId(), "viewer", oid(ada)),
        ),
      ),
    );
    expect(ok).toHaveLength(2);
    for (const e of failed) expect((e as ApiError).status).toBe(409);
    expect((await Project.findById(id).lean())?.collaborators).toHaveLength(
      FREE_LIMITS.collaborators,
    );
  });

  it("adds a person once however often it's asked, and never the owner", async () => {
    const ada = await person("Ada");
    const id = await canvasWith(ada, 0);
    const bob = new Types.ObjectId();
    await Promise.all(
      Array.from({ length: 6 }, () => addRoomCollaborator(id, bob, "viewer", oid(ada))),
    );
    await addRoomCollaborator(id, oid(ada), "editor", oid(ada));
    const stored = await Project.findById(id).lean();
    expect(stored?.collaborators.map((c) => c.userId.toString())).toEqual([bob.toString()]);
  });

  it("is a no-op for an existing member even when the canvas is full", async () => {
    const ada = await person("Ada");
    const id = await canvasWith(ada, FREE_LIMITS.collaborators);
    const member = (await Project.findById(id).lean())!.collaborators[0].userId;
    await addRoomCollaborator(id, member, "viewer", oid(ada)); // no throw
    expect(
      (await apiError(addRoomCollaborator(id, new Types.ObjectId(), "viewer", oid(ada)))).status,
    ).toBe(409);
  });
});

/* -------------------------------------------- authorization and client input */

describe("the plan is server-side only", () => {
  const ORIGIN = "http://localhost:3000";
  const noParams = { params: Promise.resolve({}) } as never;
  const post = (path: string, json: unknown) =>
    new Request(ORIGIN + path, {
      method: "POST",
      headers: { host: "localhost:3000", origin: ORIGIN, "content-type": "application/json" },
      body: JSON.stringify(json),
    });

  it("signed out: creating a room or a canvas is refused", async () => {
    expect((await roomsRoute.POST(post("/api/rooms", { mode: "shared" }), noParams)).status).toBe(
      401,
    );
    expect((await projectsRoute.POST(post("/api/projects", projectInput()), noParams)).status).toBe(
      401,
    );
    expect(await Room.countDocuments({})).toBe(0);
  });

  it("a plan sent by the browser is rejected, not trusted", async () => {
    const ada = await person("Ada");
    currentUser.value = ada;
    for (const extra of [{ plan: "pro_monthly" }, { billing: { plan: "pro_monthly" } }]) {
      const rooms = await roomsRoute.POST(
        post("/api/rooms", { mode: "shared", ...extra }),
        noParams,
      );
      expect(rooms.status).toBe(400);
      const projects = await projectsRoute.POST(
        post("/api/projects", { ...projectInput(), ...extra }),
        noParams,
      );
      expect(projects.status).toBe(400);
    }
    const stored = await User.findById(ada.id).lean<{ billing?: unknown }>();
    expect(stored?.billing ?? {}).toEqual({});
  });

  it("a session for an account that no longer exists can't create a room", async () => {
    const ghost: CurrentUser = {
      id: new Types.ObjectId().toString(),
      name: "Ghost",
      email: "ghost@example.com",
      image: null,
      username: null,
    };
    expect((await apiError(newRoom(ghost))).status).toBe(401);
    expect(await Room.countDocuments({})).toBe(0);
  });

  it("only the host can reopen a room with 'play again'", async () => {
    const [ada, bob] = await Promise.all([person("Ada"), person("Bob")]);
    const room = await newRoom(ada);
    await joinRoom(bob, room.code);
    await Room.updateOne({ _id: room.id }, { $set: { status: "ended" } });
    expect((await apiError(roomAction(bob, room.id, { action: "again" }))).status).toBe(403);
  });
});

/* ======================================================= C1 fix-up (review findings) */

describe("M1: hasPro accepts only a valid Date", () => {
  const now = new Date("2026-12-16T12:00:00.000Z");
  const at = (ms: number) => new Date(now.getTime() + ms);
  it.each([
    ["a valid Date in the future", { plan: "pro_monthly", proUntil: at(DAY) }, true],
    ["one millisecond after now", { plan: "pro_3m", proUntil: at(1) }, true],
    ["exactly now (Pro is over at proUntil)", { plan: "pro_monthly", proUntil: at(0) }, false],
    ["one millisecond before now", { plan: "pro_monthly", proUntil: at(-1) }, false],
    ["an invalid Date", { plan: "pro_monthly", proUntil: new Date(Number.NaN) }, false],
    [
      "an ISO string in the future",
      { plan: "pro_monthly", proUntil: at(DAY).toISOString() },
      false,
    ],
    [
      "a numeric timestamp in the future",
      { plan: "pro_monthly", proUntil: at(DAY).getTime() },
      false,
    ],
    [
      "a Date-like object",
      { plan: "pro_monthly", proUntil: { getTime: () => at(DAY).getTime() } },
      false,
    ],
    ["a missing proUntil", { plan: "pro_3m" }, false],
    ["a null proUntil", { plan: "pro_3m", proUntil: null }, false],
    ["the yearly plan", { plan: "pro_yearly", proUntil: at(DAY) }, true],
    ["an unknown plan", { plan: "pro_lifetime", proUntil: at(DAY) }, false],
    ["a missing plan", { proUntil: at(DAY) }, false],
    ["missing billing", undefined, false],
  ])("%s", (_label, billing, expected) => {
    const b = billing as BillingSnapshot;
    expect(hasPro(b, now)).toBe(expected);
    expect(entitlementsFor(b, now).limits).toBe(expected ? PRO_LIMITS : FREE_LIMITS);
  });

  it("hasPro and proAt agree on every stored shape; unsupported shapes are Free in both", async () => {
    const now = new Date(Date.now() + 60_000); // one pinned decision moment for both
    const at = (ms: number) => new Date(now.getTime() + ms);
    const supported: unknown[] = [
      { plan: "pro_monthly", proUntil: at(1) },
      { plan: "pro_3m", proUntil: at(DAY) },
      { plan: "pro_yearly", proUntil: at(DAY) },
      { plan: "pro_monthly", proUntil: at(0) },
      { plan: "pro_monthly", proUntil: at(-1) },
      { plan: "pro_monthly", proUntil: null },
      { plan: "free", proUntil: null },
      undefined,
    ];
    const unsupported: unknown[] = [
      { plan: "pro_monthly", proUntil: at(DAY).toISOString() },
      { plan: "pro_monthly", proUntil: at(DAY).getTime() },
      { plan: "pro_lifetime", proUntil: at(DAY) },
      { plan: 7, proUntil: at(DAY) },
      { proUntil: at(DAY) },
      { plan: "pro_monthly" },
      "pro_monthly",
    ];
    let i = 0;
    const check = async (billing: unknown) => {
      const n = i++;
      const { insertedId } = await User.collection.insertOne({
        name: `U${n}`,
        email: `u${n}@example.com`,
        ...(billing === undefined ? {} : { billing }),
      });
      const viaQuery = !!(await User.exists({ _id: insertedId, ...proAt(now) }));
      return { viaQuery, viaCode: hasPro(billing as BillingSnapshot, now) };
    };
    for (const b of supported) {
      const { viaQuery, viaCode } = await check(b);
      expect(viaQuery, JSON.stringify(b)).toBe(viaCode);
    }
    expect((await check(supported[0])).viaCode).toBe(true); // the check can say Pro
    for (const b of unsupported) {
      expect(await check(b), JSON.stringify(b)).toEqual({ viaQuery: false, viaCode: false });
    }
  });

  it("a stored string proUntil is Free for room hosting and canvas slots alike", async () => {
    const ada = await person("Ada", FREE_LIMITS.projects);
    await User.collection.updateOne(
      { _id: oid(ada) },
      { $set: { billing: { plan: "pro_monthly", proUntil: later().toISOString() } } },
    );
    const gate = await inTransaction((s) => gateOwner(oid(ada), s));
    expect(gate?.pro).toBe(false);
    expect(gate?.limits).toBe(FREE_LIMITS);
    expect((await apiError(createProject(ada.id, projectInput()))).details).toEqual({
      limit: FREE_LIMITS.projects,
      used: FREE_LIMITS.projects,
    });
    for (let n = 0; n < FREE_LIMITS.openRooms; n++) await newRoom(ada);
    expect((await apiError(newRoom(ada))).message).toContain(`${FREE_LIMITS.openRooms} open rooms`);
    expect(await getQuota(ada.id)).toEqual({
      used: FREE_LIMITS.projects,
      limit: FREE_LIMITS.projects,
    });
  });
});

describe("M2: decision-time policy for Pro running out", () => {
  /** A Pro that already ended (in real time) one second ago. */
  async function endedPro(u: CurrentUser) {
    const proUntil = new Date(Date.now() - 1000);
    await setBillingSnapshot(oid(u), { plan: "pro_monthly", proUntil });
    return proUntil;
  }

  it("rooms: Pro valid at the decision moment stands, though the commit comes after proUntil", async () => {
    const ada = await person("Ada");
    for (let n = 0; n < FREE_LIMITS.openRooms; n++) await newRoom(ada);
    const proUntil = await endedPro(ada);
    const decisions = vi
      .spyOn(entitlementClock, "now")
      .mockReturnValue(new Date(proUntil.getTime() - 1));
    const startedAt = Date.now();
    await newRoom(ada); // the 6th: allowed by Pro at its decision moment
    expect(startedAt).toBeGreaterThan(proUntil.getTime()); // so it committed after proUntil
    expect(decisions).toHaveBeenCalledTimes(1);
    expect(await openRooms(ada)).toBe(FREE_LIMITS.openRooms + 1); // and it stays
    decisions.mockRestore();
    expect((await apiError(newRoom(ada))).status).toBe(409); // later decisions are Free
  });

  it.each([0, 1])("rooms: a decision %i ms after proUntil is Free", async (offset) => {
    const ada = await person("Ada");
    for (let n = 0; n < FREE_LIMITS.openRooms; n++) await newRoom(ada);
    const proUntil = await endedPro(ada);
    vi.spyOn(entitlementClock, "now").mockReturnValue(new Date(proUntil.getTime() + offset));
    const err = await apiError(newRoom(ada));
    expect(err.status).toBe(409);
    expect(err.message).toContain(`${FREE_LIMITS.openRooms} open rooms`);
    expect(await openRooms(ada)).toBe(FREE_LIMITS.openRooms);
  });

  it("canvases: Pro at the decision moment allows the slot; at proUntil exactly it doesn't", async () => {
    const ada = await person("Ada", FREE_LIMITS.projects);
    const proUntil = await endedPro(ada);
    const clock = vi.spyOn(entitlementClock, "now");

    clock.mockReturnValue(new Date(proUntil.getTime() - 1));
    const startedAt = Date.now();
    await createProject(ada.id, projectInput("Decided on Pro"));
    expect(startedAt).toBeGreaterThan(proUntil.getTime());
    expect((await getQuota(ada.id)).used).toBe(FREE_LIMITS.projects + 1);

    for (const offset of [0, 1]) {
      clock.mockReturnValue(new Date(proUntil.getTime() + offset));
      const err = await apiError(createProject(ada.id, projectInput()));
      expect(err.details).toEqual({ limit: FREE_LIMITS.projects, used: FREE_LIMITS.projects + 1 });
    }
  });

  it("canvases: a retried attempt decides again, at its own moment", async () => {
    const ada = await person("Ada", FREE_LIMITS.projects);
    const proUntil = await endedPro(ada);
    // Hold the owner's document (a plan write that keeps the same values).
    const session = await mongoose.startSession();
    try {
      session.startTransaction();
      await setBillingSnapshot(oid(ada), { plan: "pro_monthly", proUntil }, session);
      // First attempt decides just before proUntil, every later one just after.
      const clock = vi
        .spyOn(entitlementClock, "now")
        .mockReturnValueOnce(new Date(proUntil.getTime() - 1))
        .mockReturnValue(new Date(proUntil.getTime() + 1));
      const create = createProject(ada.id, projectInput()).then(
        () => null,
        (e: unknown) => e,
      );
      await sleep(300);
      await session.commitTransaction();
      const err = await create;
      expect(clock.mock.calls.length).toBeGreaterThanOrEqual(2);
      expect((err as ApiError).details).toEqual({
        limit: FREE_LIMITS.projects,
        used: FREE_LIMITS.projects,
      });
    } finally {
      await session.endSession();
    }
  });
});

describe("L1: a room past its close stays closed", () => {
  async function closeNow(roomId: string) {
    const past = new Date(Date.now() - 1000);
    await Room.updateOne({ _id: roomId }, { $set: { expiresAt: past } });
    return past;
  }
  /** Not brought back: gone (TTL monitor), or its close is unchanged. */
  async function expectStillClosed(roomId: string, past: Date) {
    const r = await Room.findById(roomId).lean();
    if (r) expect(r.expiresAt.getTime()).toBeLessThanOrEqual(past.getTime());
    return r;
  }

  it.each([
    ["settings", { action: "settings", name: "Back again" }],
    ["end", { action: "end" }],
    ["tick", { action: "tick" }],
  ])("the host's '%s' can't revive it before the TTL monitor deletes it", async (_l, action) => {
    const ada = await person("Ada");
    const room = await newRoom(ada);
    const past = await closeNow(room.id);
    expect((await apiError(roomAction(ada, room.id, action))).status).toBe(404);
    const r = await expectStillClosed(room.id, past);
    if (r) {
      expect(r.status).toBe("lobby");
      expect(r.name).not.toBe("Back again");
    }
  });

  it("reading it and joining it are refused too", async () => {
    const [ada, bob] = await Promise.all([person("Ada"), person("Bob")]);
    const room = await newRoom(ada);
    const past = await closeNow(room.id);
    expect((await apiError(getRoom(ada.id, room.id))).status).toBe(404);
    await apiError(joinRoom(bob, room.code));
    const r = await expectStillClosed(room.id, past);
    if (r) expect(r.participants).toHaveLength(1);
  });

  it("'play again' can't reopen an ended room past its close", async () => {
    const ada = await person("Ada");
    const room = await newRoom(ada);
    await Room.updateOne({ _id: room.id }, { $set: { status: "ended" } });
    const past = await closeNow(room.id);
    expect((await apiError(roomAction(ada, room.id, { action: "again" }))).status).toBe(404);
    const r = await expectStillClosed(room.id, past);
    if (r) expect(r.status).toBe("ended");
  });

  it("drawing's keep-alive extends an open room but never a closed one, even from an old copy", async () => {
    const ada = await person("Ada");
    const open = await newRoom(ada);
    const soon = new Date(Date.now() + 60 * 60 * 1000); // live, closing within the hour
    await Room.updateOne({ _id: open.id }, { $set: { status: "live", expiresAt: soon } });
    // Control: open, so it is extended (by weeks).
    await keepRoomOpen((await Room.findById(open.id).lean<LeanRoom>())!);
    expect((await Room.findById(open.id).lean())!.expiresAt.getTime()).toBeGreaterThan(
      Date.now() + 7 * DAY,
    );

    const closing = await newRoom(ada);
    await Room.updateOne({ _id: closing.id }, { $set: { status: "live", expiresAt: soon } });
    const copy = (await Room.findById(closing.id).lean<LeanRoom>())!; // read while still open
    const past = await closeNow(closing.id);
    await keepRoomOpen(copy); // the stale copy says open; the write condition says closed
    await expectStillClosed(closing.id, past);
    const fresh = await Room.findById(closing.id).lean<LeanRoom>();
    if (fresh) await keepRoomOpen(fresh); // and the current copy
    await expectStillClosed(closing.id, past);
  });
});

describe("L2: only a duplicate on the code index is retried", () => {
  const dup = (keyPattern?: Record<string, number>) =>
    Object.assign(new Error("E11000 duplicate key error"), {
      code: 11000,
      ...(keyPattern ? { keyPattern } : {}),
    });

  it("retries when keyPattern names `code`", async () => {
    const ada = await person("Ada");
    const create = vi.spyOn(Room, "create").mockRejectedValueOnce(dup({ code: 1 }));
    await newRoom(ada);
    expect(create).toHaveBeenCalledTimes(2);
    expect(await Room.countDocuments({ hostId: oid(ada) })).toBe(1);
  });

  it.each([
    ["no keyPattern", undefined],
    ["another unique key", { name: 1 }],
  ])("passes on a duplicate with %s, without retrying", async (_l, keyPattern) => {
    const ada = await person("Ada");
    const err = dup(keyPattern);
    const create = vi.spyOn(Room, "create").mockRejectedValueOnce(err);
    await expect(newRoom(ada)).rejects.toBe(err);
    expect(create).toHaveBeenCalledTimes(1);
    expect(await Room.countDocuments({})).toBe(0);
  });
});

describe("L4: plan snapshots are checked at runtime", () => {
  it("accepts the valid shapes", async () => {
    const ada = await person("Ada");
    const until = later();
    for (const snap of [
      { plan: "pro_monthly", proUntil: until },
      { plan: "pro_3m", proUntil: until },
      { plan: "free", proUntil: null },
    ] as const) {
      expect(await setBillingSnapshot(oid(ada), snap)).toBe(true);
      const row = await User.findById(ada.id).lean<{ billing?: unknown }>();
      expect(row?.billing).toEqual(snap);
    }
  });

  it("rejects unknown and malformed ones and writes nothing", async () => {
    const ada = await person("Ada");
    await makePro(ada);
    const before = await User.findById(ada.id).lean();
    const bad: unknown[] = [
      null,
      undefined,
      "pro_monthly",
      {},
      { plan: "pro", proUntil: later() },
      { plan: "", proUntil: null },
      { plan: "PRO_MONTHLY", proUntil: later() },
      { plan: 5, proUntil: later() },
      { plan: { $ne: null }, proUntil: later() },
      { plan: "pro_monthly", proUntil: null },
      { plan: "pro_monthly" },
      { plan: "pro_monthly", proUntil: new Date(Number.NaN) },
      { plan: "pro_monthly", proUntil: later().toISOString() },
      { plan: "pro_monthly", proUntil: Date.now() + DAY },
      { plan: "free", proUntil: later() },
      { plan: "free" },
    ];
    for (const snap of bad) {
      await expect(
        setBillingSnapshot(oid(ada), snap as never),
        JSON.stringify(snap),
      ).rejects.toThrow(TypeError);
    }
    expect(await User.findById(ada.id).lean()).toEqual(before);
  });
});

describe("L6: what people are told when there's no room", () => {
  it("names the real limit and how many to delete", () => {
    expect(canvasLimitHint(99, 100)).toBeNull();
    expect(canvasLimitHint(100, 100)).toBe(
      "You've reached the limit of 100 canvases. Delete a canvas to make room for a new one.",
    );
    expect(canvasLimitHint(300, 300)).toContain("limit of 300 canvases");
    expect(canvasLimitHint(101, 100)).toBe(
      "You have 101 canvases and your plan allows 100. They all stay, but a new one needs room: delete 2 canvases first.",
    );
    expect(restoreBlockedMessage(100, 100)).toBe(
      "Restoring needs a free canvas slot, and you're using 100 of 100. Delete 1 canvas first, then restore this one.",
    );
    expect(restoreBlockedMessage(150, 100, "16 January 2027")).toBe(
      "Restoring needs a free canvas slot, and you're using 150 of 100. Delete 51 canvases first, then restore this one. It stays in Recently deleted until at least 16 January 2027; after that it can be deleted for good.",
    );
  });

  it("a refused restore stays in the bin and says how long it is kept", async () => {
    const ada = await person("Ada");
    const p = await createProject(ada.id, projectInput("Kept"));
    await deleteProject(ada.id, p.id);
    const deletedAt = (await Project.findById(p.id).lean())!.deletedAt as Date;
    await User.updateOne({ _id: ada.id }, { $set: { projectCount: 120 } }); // over, after a downgrade

    const err = await apiError(restoreProject(ada.id, p.id));
    expect(err.status).toBe(409);
    expect(err.code).toBe("PROJECT_LIMIT_REACHED");
    expect(err.details).toEqual({
      limit: FREE_LIMITS.projects,
      used: 120,
      keptUntil: new Date(deletedAt.getTime() + TRASH_KEEP_DAYS * DAY).toISOString(),
    });
    expect(err.message).toBe(restoreBlockedMessage(120, FREE_LIMITS.projects));
    expect((await Project.findById(p.id).lean())!.deletedAt).toEqual(deletedAt);

    // With room again (no exemption needed), it comes back.
    await User.updateOne({ _id: ada.id }, { $set: { projectCount: FREE_LIMITS.projects - 1 } });
    await restoreProject(ada.id, p.id);
    expect((await Project.findById(p.id).lean())!.deletedAt).toBeNull();
    expect((await getQuota(ada.id)).used).toBe(FREE_LIMITS.projects);
  });

  it("the keep time in the message is the one the maintenance job uses", () => {
    expect(TRASH_KEEP_MS).toBe(TRASH_KEEP_DAYS * DAY);
  });
});

describe("L3: room canvases stay within the room size", () => {
  it("a full started shared room's canvas has 15 collaborators, and nobody leaves after the start", async () => {
    const host = await person("Host");
    await makePro(host);
    const room = await newRoom(host);
    const guests = [];
    for (let n = 1; n < ROOM_MAX_PARTICIPANTS; n++) {
      const g = await person(`Guest${n}`);
      await joinRoom(g, room.code);
      guests.push(g);
    }
    await roomAction(host, room.id, { action: "start" });
    const canvasId = (await Room.findById(room.id).lean())!.participants[0].canvasId;
    const canvas = await Project.findById(canvasId).lean();
    expect(canvas!.collaborators).toHaveLength(ROOM_MAX_PARTICIPANTS - 1);
    expect(canvas!.collaborators.length).toBeLessThan(PRO_LIMITS.collaborators);
    // Started rooms never lose people, so the list can't be refilled by leave-and-join.
    expect((await apiError(roomAction(guests[0], room.id, { action: "leave" }))).status).toBe(409);
    expect(
      (await apiError(roomAction(host, room.id, { action: "remove", userId: guests[0].id })))
        .status,
    ).toBe(409);
  });
});

describe("sharing uses the owner's plan atomically", () => {
  it("Pro concurrent additions stop at fifty", async () => {
    const owner = await person("Pro owner");
    await makePro(owner);
    const p = await createProject(owner.id, projectInput());
    await Project.updateOne(
      { _id: p.id },
      {
        $set: {
          collaborators: Array.from({ length: 49 }, () => ({
            userId: new Types.ObjectId(),
            role: "viewer",
            addedBy: oid(owner),
            addedAt: new Date(),
          })),
        },
      },
    );
    const guests = await Promise.all([person("First"), person("Second")]);
    const results = await Promise.allSettled(
      guests.map((u) =>
        addRoomCollaborator(new Types.ObjectId(p.id), oid(u), "viewer", oid(owner)),
      ),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((await Project.findById(p.id).lean())!.collaborators).toHaveLength(50);
  });

  it("admission over the Free sharing limit rolls back room membership and the request", async () => {
    const host = await person("Host");
    const room = await newRoom(host);
    for (let i = 0; i < 10; i++) await joinRoom(await person(`Guest${i}`), room.code);
    await roomAction(host, room.id, { action: "start" });
    const extra = await person("Extra");
    await joinRoom(extra, room.code);
    const before = await Room.findById(room.id).lean();
    expect(
      (await apiError(roomAction(host, room.id, { action: "admit", userId: extra.id }))).code,
    ).toBe("SHARING_LIMIT");
    const after = await Room.findById(room.id).lean();
    expect(after!.participants).toEqual(before!.participants);
    expect(after!.requests).toEqual(before!.requests);
    expect(after!.rev).toBe(before!.rev);
  });
  it("concurrent additions stop at ten for Free, and Pro can share beyond ten", async () => {
    const owner = await person("Owner");
    const p = await createProject(owner.id, projectInput());
    const guests = await Promise.all(Array.from({ length: 12 }, (_, i) => person(`Member${i}`)));
    const add = (u: CurrentUser) =>
      addRoomCollaborator(new Types.ObjectId(p.id), oid(u), "viewer", oid(owner));
    const first = await Promise.allSettled(guests.map(add));
    expect(first.filter((r) => r.status === "fulfilled")).toHaveLength(10);
    expect((await Project.findById(p.id).lean())!.collaborators).toHaveLength(10);
    await makePro(owner);
    await Promise.all(guests.map(add));
    expect((await Project.findById(p.id).lean())!.collaborators).toHaveLength(12);
    await setBillingSnapshot(oid(owner), { plan: "free", proUntil: null });
    await Promise.all(guests.map(add)); // existing access is idempotent above the Free cap
    const extra = await person("Extra");
    expect((await apiError(add(extra))).code).toBe("SHARING_LIMIT");
    expect((await Project.findById(p.id).lean())!.collaborators).toHaveLength(12);
  });

  it("refuses a Free room start above the sharing limit without creating partial canvases", async () => {
    const host = await person("Host");
    const room = await newRoom(host);
    for (let i = 0; i < 11; i++) await joinRoom(await person(`Guest${i}`), room.code);
    expect((await apiError(roomAction(host, room.id, { action: "start" }))).code).toBe(
      "SHARING_LIMIT",
    );
    expect(await Project.countDocuments({ roomId: room.id })).toBe(0);
    expect((await Room.findById(room.id).lean())!.status).toBe("lobby");
    expect((await User.findById(host.id).lean())!.projectCount).toBe(0);
  });

  it("the feature endpoint uses the owner's layer allowance and the viewer's export plan", async () => {
    const owner = await person("Owner"),
      viewer = await person("Viewer"),
      outsider = await person("Outsider");
    await makePro(owner);
    const p = await createProject(owner.id, projectInput());
    await addRoomCollaborator(new Types.ObjectId(p.id), oid(viewer), "viewer", oid(owner));
    const { GET } = await import("@/app/api/billing/features/route");
    const read = () =>
      GET(new Request(`http://localhost/api/billing/features?projectId=${p.id}`), {
        params: Promise.resolve({}),
      });
    currentUser.value = viewer;
    expect(await (await read()).json()).toEqual({ pro: false, layerLimit: 64 });
    currentUser.value = outsider;
    expect((await read()).status).toBe(404);
    currentUser.value = null;
    expect((await read()).status).toBe(401);
  });
});
