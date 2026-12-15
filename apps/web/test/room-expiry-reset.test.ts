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
    expect(r.out).toMatch(/lobby\s+1 rooms, 1 past their old close time/);
    expect(r.out).not.toContain("AAAA1111");
    expect(r.out).not.toContain("Room ");
    expect((await rooms.find({ expiresAt: past }).toArray()).length).toBe(2);
  });

  it("gives every room a close time from now under today's rules; nothing else changes", async () => {
    const past = new Date(Date.now() - 20 * DAY);
    const soon = new Date(Date.now() + 2 * DAY);
    const docs = [
      old("lobby", past, "AAAA1111"),
      old("live", past, "BBBB2222"),
      old("paused", soon, "CCCC3333"),
      old("ended", past, "DDDD4444"),
    ];
    await rooms.insertMany(docs);
    const before = Date.now();
    const r = await script("db-rooms-reset-expiry.mjs", ["--apply"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("Done: 4 rooms changed; 0 still past their close time");
    const after = await rooms.find({}).toArray();
    const want = { lobby: DAY, live: 30 * DAY, paused: 30 * DAY, ended: 7 * DAY } as const;
    for (const d of docs) {
      const now = after.find((a) => a._id.equals(d._id))!;
      const ms = (now.expiresAt as Date).getTime() - before;
      const w = want[d.status as keyof typeof want];
      expect(ms).toBeGreaterThanOrEqual(w - 60_000);
      expect(ms).toBeLessThanOrEqual(w + 60_000);
      // Only the close time changed.
      expect({ ...now, expiresAt: null }).toEqual({ ...d, expiresAt: null });
    }
  });

  it("refuses production without --allow-db=draw", async () => {
    const r = await script("db-rooms-reset-expiry.mjs", ["--apply"], "draw");
    expect(r.code).toBe(2);
    expect(r.out).toContain("Refusing");
  });
});

describe("the index script never lets the rooms TTL index delete rooms at once", () => {
  it("blocks it while rooms are past their close time, creates it after the reset", async () => {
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
    expect(r.code).toBe(0);
    expect(r.out).toContain('created   rooms {"expiresAt":1}');
    idx = await rooms.indexes();
    expect(idx.find((i) => i.key.expiresAt === 1)?.expireAfterSeconds).toBe(0);
    expect(await rooms.countDocuments()).toBe(2);
  });
});
