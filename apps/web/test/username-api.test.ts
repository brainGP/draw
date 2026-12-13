import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { CurrentUser } from "@/lib/auth/session";
import { Room } from "@/models/Room";
import { User } from "@/models/User";
import { makeUser, startReplSet } from "./helpers/replset";

/**
 * Usernames through the real route handlers on an isolated replica set: the live check,
 * saving, the unique index under a race, and renaming the person in their rooms.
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

const route = await import("@/app/api/me/username/route");
const rooms = await import("@/app/api/rooms/route");
const { usernameChangeLimiter, usernameCheckLimiter } = await import("@/lib/api/rate-limit");
const { setUsername, suggestFreeUsername } = await import("@/lib/users/service");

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

async function user(name: string): Promise<CurrentUser> {
  const id = await makeUser(name);
  return { id, name, email: `${name.toLowerCase()}@example.com`, image: null, username: null };
}
const check = (u: CurrentUser, name: string) => {
  currentUser.value = u;
  return route.GET(req(`/api/me/username?name=${encodeURIComponent(name)}`), noParams);
};
const save = (u: CurrentUser, username: unknown) => {
  currentUser.value = u;
  return route.PUT(req("/api/me/username", { method: "PUT", json: { username } }), noParams);
};

let db: Awaited<ReturnType<typeof startReplSet>>;
beforeAll(async () => {
  db = await startReplSet("drawtogether_username_test");
}, 120_000);
afterAll(async () => {
  await db?.stop();
});
beforeEach(async () => {
  await db.reset();
  currentUser.value = null;
  usernameCheckLimiter.reset();
  usernameChangeLimiter.reset();
});

describe("/api/me/username", () => {
  it("needs a session", async () => {
    currentUser.value = null;
    const res = await route.GET(req("/api/me/username?name=anna"), noParams);
    expect(res.status).toBe(401);
  });

  it("checks, saves (normalized) and then reports the name taken for others", async () => {
    const anna = await user("Anna");
    const bob = await user("Bob");
    expect(await (await check(anna, "Anna_S")).json()).toEqual({
      username: "anna_s",
      available: true,
      problem: null,
    });
    const res = await save(anna, " @Anna_S ");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ username: "anna_s" });
    expect((await User.findById(anna.id).lean())?.username).toBe("anna_s");

    // Her own name is "free" for her, taken for Bob.
    expect((await (await check(anna, "anna_s")).json()).available).toBe(true);
    const forBob = await (await check(bob, "ANNA_S")).json();
    expect(forBob).toMatchObject({ available: false, problem: "That username is taken" });
    const taken = await save(bob, "anna_s");
    expect(taken.status).toBe(409);
    expect((await taken.json()).error.code).toBe("USERNAME_TAKEN");
  });

  it("rejects invalid names with the reason", async () => {
    const anna = await user("Anna");
    const res = await save(anna, "1x");
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toMatch(/At least 3|Start with a letter/);
    expect((await (await check(anna, "admin")).json()).problem).toMatch(/reserved/);
    expect((await save(anna, { $gt: "" })).status).toBe(400);
  });

  it("lets only one of two simultaneous claims win (unique index)", async () => {
    // Straight to the service: the faked session is one shared value, so two requests in
    // flight at once would both run as the last user set.
    const [a, b] = await Promise.all([user("A1"), user("B1")]);
    const results = await Promise.allSettled([
      setUsername(a.id, "sameone"),
      setUsername(b.id, "sameone"),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    const lost = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(lost.reason).toMatchObject({ status: 409, code: "USERNAME_TAKEN" });
    expect(await User.countDocuments({ username: "sameone" })).toBe(1);
  });

  it("renames the person in rooms that are still going", async () => {
    const anna = await user("Anna");
    currentUser.value = anna;
    const created = await rooms.POST(
      req("/api/rooms", { method: "POST", json: { mode: "shared" } }),
      noParams,
    );
    expect(created.status).toBe(201);
    const { room } = (await created.json()) as { room: { id: string; name: string } };
    const before = await Room.findById(room.id).lean();
    expect(before?.participants[0].name).toBe("Anna");

    expect((await save(anna, "doodler")).status).toBe(200);
    const after = await Room.findById(room.id).lean();
    expect(after?.participants[0].name).toBe("doodler");
    expect(after?.rev).toBe((before?.rev ?? 0) + 1);
  });

  it("limits how often the name changes", async () => {
    const anna = await user("Anna");
    for (let i = 0; i < 10; i++) expect((await save(anna, `name${i}x`)).status).toBe(200);
    expect((await save(anna, "onemore")).status).toBe(429);
  });

  it("suggests a free name", async () => {
    const first = await user("Anna Smith");
    await save(first, "annasmith");
    const second = await user("Anna Smith");
    const s = await suggestFreeUsername({ id: second.id, name: "Anna Smith", email: "x@e.com" });
    expect(s).toMatch(/^annasmith\d+$/);
  });
});
