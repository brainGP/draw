import { execFile } from "node:child_process";
import { promisify } from "node:util";
import mongoose from "mongoose";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { expiryFor } from "@/lib/rooms/constants";
import { roomExpiryFor } from "../scripts/room-expiry-rules.mjs";
import { startReplSet } from "./helpers/replset";

/**
 * The one-time room close-time reset (scripts/db-rooms-reset-expiry.mjs) and the guard in
 * the index script that keeps the rooms TTL index from deleting rooms the moment it is
 * created. Both run as real scripts against their own database on a test replica set.
 */
const run = promisify(execFile);
const DAY = 24 * 60 * 60 * 1000;
const DB = "drawtogether_reset_expiry_test";

async function script(file: string, args: string[], db = DB) {
  try {
    const { stdout } = await run(process.execPath, [`scripts/${file}`, ...args], {
      env: { ...process.env, MONGODB_DB: db },
    });
    return { code: 0, out: stdout };
  } catch (err) {
    const e = err as { code: number; stdout: string; stderr: string };
    return { code: e.code, out: e.stdout + e.stderr };
  }
}

let db: Awaited<ReturnType<typeof startReplSet>>;
let rooms: mongoose.mongo.Collection;
beforeAll(async () => {
  db = await startReplSet("drawtogether_reset_expiry_app");
  rooms = mongoose.connection.getClient().db(DB).collection("rooms");
}, 120_000);
afterAll(async () => {
  await db?.stop();
});
beforeEach(async () => {
  await mongoose.connection.getClient().db(DB).dropDatabase();
});

const old = (status: string, expiresAt: Date, code: string) => ({
  _id: new mongoose.Types.ObjectId(),
  code,
  name: `Room ${code}`,
  status,
  hostId: new mongoose.Types.ObjectId(),
  participants: [],
  rev: 3,
  expiresAt,
});

describe("the scripts use the app's close times", () => {
  it("for every status", () => {
    const now = Date.now();
    for (const s of ["lobby", "live", "paused", "ended", "unknown"]) {
      expect(roomExpiryFor(s, now).getTime()).toBe(expiryFor(s, now).getTime());
    }
  });
});

describe("resetting room close times (one time, before the TTL index)", () => {
  it("dry run changes nothing and prints counts only", async () => {
    const past = new Date(Date.now() - 20 * DAY);
    await rooms.insertMany([old("lobby", past, "AAAA1111"), old("live", past, "BBBB2222")]);
    const r = await script("db-rooms-reset-expiry.mjs", []);
    expect(r.code).toBe(0);
    expect(r.out).toContain("Dry run: nothing changed.");
    expect(r.out).toContain("2 rooms skipped");
    expect(r.out).not.toContain("AAAA1111");
    expect(r.out).not.toContain("Room ");
    expect((await rooms.find({ expiresAt: past }).toArray()).length).toBe(2);
  });

  it("refreshes only known, strictly unexpired BSON dates and preserves all skipped bytes", async () => {
    const past = new Date(Date.now() - 20 * DAY);
    const soon = new Date(Date.now() + DAY);
    const invalid = [
      old("lobby", past, "AAAA1111"),
      old("live", past, "BBBB2222"),
      old("ended", past, "DDDD4444"),
      old("unknown", soon, "EEEE5555"),
      { ...old("live", soon, "FFFF6666"), expiresAt: null },
      { ...old("live", soon, "GGGG7777"), expiresAt: soon.toISOString() },
      Object.fromEntries(
        Object.entries(old("live", soon, "HHHH8888")).filter(([key]) => key !== "expiresAt"),
      ),
    ];
    const eligible = old("paused", soon, "CCCC3333");
    await rooms.insertMany([...invalid, eligible]);
    const before = await rooms
      .find({ _id: { $ne: eligible._id } })
      .sort({ _id: 1 })
      .toArray();
    const dry = await script("db-rooms-reset-expiry.mjs", []);
    expect(dry.out).toContain("paused: 1 eligible rooms");
    expect(dry.out).toContain("7 rooms skipped");
    const r = await script("db-rooms-reset-expiry.mjs", ["--apply"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("Done: 1 eligible rooms changed");
    expect(
      await rooms
        .find({ _id: { $ne: eligible._id } })
        .sort({ _id: 1 })
        .toArray(),
    ).toEqual(before);
    expect((await rooms.findOne({ _id: eligible._id }))!.expiresAt.getTime()).toBeGreaterThan(
      Date.now() + 29 * DAY,
    );
  });

  it("reports plan-aware host caps using the shared catalog, with strict billing dates", async () => {
    const users = mongoose.connection.getClient().db(DB).collection("users");
    const free = new mongoose.Types.ObjectId(),
      pro = new mongoose.Types.ObjectId(),
      malformed = new mongoose.Types.ObjectId();
    await users.insertMany([
      { _id: free },
      { _id: pro, billing: { plan: "pro_yearly", proUntil: new Date(Date.now() + DAY) } },
      {
        _id: malformed,
        billing: { plan: "pro_yearly", proUntil: new Date(Date.now() + DAY).toISOString() },
      },
    ]);
    await rooms.insertMany(
      [free, pro, malformed].flatMap((hostId, i) =>
        Array.from({ length: 5 }, (_, j) => ({
          ...old("live", new Date(Date.now() + DAY), `${i}-${j}`),
          hostId,
        })),
      ),
    );
    const r = await script("db-rooms-reset-expiry.mjs", []);
    expect(r.code).toBe(0);
    expect(r.out).toContain("2 hosts at their configured 5-room limit");
    expect(r.out).not.toContain("15-room limit"); // Pro's five open rooms aren't full.
    await rooms.insertMany(
      Array.from({ length: 10 }, (_, j) => ({
        ...old("live", new Date(Date.now() + DAY), `extra-${j}`),
        hostId: pro,
      })),
    );
    const fullPro = await script("db-rooms-reset-expiry.mjs", []);
    expect(fullPro.out).toContain("1 hosts at their configured 15-room limit");
  });

  it("refuses production without --allow-db=draw", async () => {
    const r = await script("db-rooms-reset-expiry.mjs", ["--apply"], "draw");
    expect(r.code).toBe(2);
    expect(r.out).toContain("Refusing");
  });
});

describe("the index script never lets the rooms TTL index delete rooms at once", () => {
  it("keeps TTL blocked after reset preserves expired rooms; only explicit handling unblocks it", async () => {
    await rooms.insertMany([
      old("live", new Date(Date.now() - 3 * DAY), "AAAA1111"),
      old("lobby", new Date(Date.now() + DAY), "BBBB2222"),
    ]);
    const dry = await script("db-indexes.mjs", []);
    expect(dry.out).toContain(
      'missing   rooms {"expiresAt":1}: 1 documents are past their time and would be deleted at once',
    );
    let r = await script("db-indexes.mjs", ["--apply"]);
    expect(r.code).toBe(4);
    expect(r.out).toContain('BLOCKED   rooms {"expiresAt":1}');
    expect(r.out).toContain('created   rooms {"code":1}'); // the others still go ahead
    let idx = await rooms.indexes();
    expect(idx.some((i) => i.key.expiresAt === 1)).toBe(false);
    expect(await rooms.countDocuments()).toBe(2);

    expect((await script("db-rooms-reset-expiry.mjs", ["--apply"])).code).toBe(0);
    r = await script("db-indexes.mjs", ["--apply"]);
    expect(r.code).toBe(4); // Refresh never revives the expired fixture.
    // Explicitly remove this isolated test fixture, modeling separately approved handling.
    await rooms.deleteOne({ code: "AAAA1111" });
    r = await script("db-indexes.mjs", ["--apply"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain('created   rooms {"expiresAt":1}');
    idx = await rooms.indexes();
    expect(idx.find((i) => i.key.expiresAt === 1)?.expireAfterSeconds).toBe(0);
    expect(await rooms.countDocuments()).toBe(1);
  });
});
