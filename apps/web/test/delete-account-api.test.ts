import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Types } from "mongoose";
import type { CurrentUser } from "@/lib/auth/session";
import { Account } from "@/models/Account";
import { CanvasDoc } from "@/models/CanvasDoc";
import { Project } from "@/models/Project";
import { ProjectOpen } from "@/models/ProjectOpen";
import { Room } from "@/models/Room";
import { Session } from "@/models/Session";
import { User } from "@/models/User";
import { canvasFixture, makeUser, startReplSet } from "./helpers/replset";

/**
 * Deleting an account through DELETE /api/me on an isolated replica set: the confirmation,
 * everything that's theirs going, other people's things staying, and the cookie cleared.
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

const me = await import("@/app/api/me/route");
const projects = await import("@/app/api/projects/route");
const rooms = await import("@/app/api/rooms/route");
const join = await import("@/app/api/rooms/join/route");
const { accountDeleteLimiter } = await import("@/lib/api/rate-limit");

const ORIGIN = "http://localhost:3000";
const noParams = { params: Promise.resolve({}) } as never;
function req(path: string, init: RequestInit & { json?: unknown } = {}) {
  const headers = new Headers(init.headers);
  headers.set("host", "localhost:3000");
  if (init.method && init.method !== "GET") headers.set("origin", ORIGIN);
  let body = init.body;
  if (init.json !== undefined) {
    headers.set("content-type", "application/json");
    body = JSON.stringify(init.json);
  }
  return new Request(ORIGIN + path, { ...init, headers, body });
}

async function person(name: string, username: string | null): Promise<CurrentUser> {
  const id = await makeUser(name);
  if (username) await User.updateOne({ _id: id }, { $set: { username } });
  return { id, name, email: `${name.toLowerCase()}@example.com`, image: null, username };
}
const as = (u: CurrentUser) => (currentUser.value = u);
const del = (confirm: string) =>
  me.DELETE(req("/api/me", { method: "DELETE", json: { confirm } }), noParams);
async function newCanvas(name: string) {
  const res = await projects.POST(
    req("/api/projects", {
      method: "POST",
      json: { name, canvasWidth: 1000, canvasHeight: 800 },
    }),
    noParams,
  );
  expect(res.status).toBe(201);
  return ((await res.json()) as { project: { id: string } }).project.id;
}

let db: Awaited<ReturnType<typeof startReplSet>>;
beforeAll(async () => {
  db = await startReplSet("drawtogether_delete_test");
}, 120_000);
afterAll(async () => {
  await db?.stop();
});
beforeEach(async () => {
  await db.reset();
  await Account.deleteMany({});
  accountDeleteLimiter.reset();
});

describe("DELETE /api/me", () => {
  it("needs the exact confirmation", async () => {
    as(await person("Ada", "ada"));
    expect((await del("delete")).status).toBe(400);
    expect((await del("ad")).status).toBe(400);
    expect(await User.countDocuments()).toBe(1);
    // Before a username exists, the word is "delete".
    as(await person("Bo", null));
    expect((await del("DELETE ")).status).toBe(204);
  });

  it("deletes everything that's theirs and leaves others' things", async () => {
    const ada = await person("Ada", "ada");
    const bo = await person("Bo", "bo");
    const adaId = new Types.ObjectId(ada.id);

    as(ada);
    const solo = await newCanvas("Mine");
    await canvasFixture(() =>
      CanvasDoc.create({
        _id: solo,
        codec: "zstd",
        state: Buffer.from([1]),
        rawBytes: 1,
        rev: 1,
      }),
    );
    await Account.create({
      userId: adaId,
      type: "oauth",
      provider: "google",
      providerAccountId: "g-ada",
    });
    await Session.create({
      sessionToken: "s-ada",
      userId: adaId,
      expires: new Date(Date.now() + 1e6),
    });

    // Ada hosts a room Bo joined, and joined a room Bo hosts.
    const hosted = await rooms.POST(
      req("/api/rooms", { method: "POST", json: { mode: "shared" } }),
      noParams,
    );
    const adaRoom = ((await hosted.json()) as { room: { id: string; code: string } }).room;
    as(bo);
    const boCanvas = await newCanvas("Bo's own");
    await Project.updateOne(
      { _id: boCanvas },
      { $set: { lastEditedBy: adaId } },
      { timestamps: false },
    );
    const res = await rooms.POST(
      req("/api/rooms", { method: "POST", json: { mode: "shared" } }),
      noParams,
    );
    const boRoom = ((await res.json()) as { room: { id: string; code: string } }).room;
    expect(
      (
        await join.POST(
          req("/api/rooms/join", { method: "POST", json: { code: adaRoom.code } }),
          noParams,
        )
      ).status,
    ).toBe(200);
    as(ada);
    expect(
      (
        await join.POST(
          req("/api/rooms/join", { method: "POST", json: { code: boRoom.code } }),
          noParams,
        )
      ).status,
    ).toBe(200);

    const out = await del("ada");
    expect(out.status).toBe(204);
    expect(out.headers.getSetCookie().join("\n")).toMatch(
      /authjs\.session-token=; Path=\/; Max-Age=0/,
    );

    expect(await User.exists({ _id: adaId })).toBeNull();
    expect(await Account.countDocuments({ userId: adaId })).toBe(0);
    expect(await Session.countDocuments({ userId: adaId })).toBe(0);
    expect(await Project.countDocuments({ ownerId: adaId })).toBe(0);
    expect(await CanvasDoc.exists({ _id: solo })).toBeNull();
    expect(await ProjectOpen.countDocuments({ userId: adaId })).toBe(0);

    const a = await Room.findById(adaRoom.id).lean();
    expect(a?.status).toBe("ended");
    expect(a?.participants.map((p) => p.userId.toString())).toEqual([bo.id]);
    const b = await Room.findById(boRoom.id).lean();
    expect(b?.status).toBe("lobby");
    expect(b?.participants.map((p) => p.userId.toString())).toEqual([bo.id]);

    // Bo keeps everything, minus Ada's traces.
    const kept = await Project.findById(boCanvas).lean();
    expect(kept?.lastEditedBy ?? null).toBeNull();
    expect(await User.exists({ _id: bo.id })).not.toBeNull();
  });
});
