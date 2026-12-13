import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Types } from "mongoose";
import type { CurrentUser } from "@/lib/auth/session";
import { Project } from "@/models/Project";
import { makeUser, startReplSet } from "./helpers/replset";

/**
 * F8 (approved option a): "drawing started" metadata. Route-level, through the real handlers
 * and an isolated in-memory replica set; only the session lookup is replaced.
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

const collection = await import("@/app/api/projects/route");
const item = await import("@/app/api/projects/[id]/route");
const started = await import("@/app/api/projects/[id]/drawing-started/route");
const duplicate = await import("@/app/api/projects/[id]/duplicate/route");
const service = await import("@/lib/projects/service");

const ORIGIN = "http://localhost:3000";
const H = { host: "localhost:3000", origin: ORIGIN };
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const noParams = { params: Promise.resolve({}) } as never;

let db: Awaited<ReturnType<typeof startReplSet>>;
beforeAll(async () => (db = await startReplSet("drawing_started_test")));
afterAll(async () => db?.stop());
beforeEach(async () => {
  await db.reset();
  currentUser.value = null;
});

const users: Record<string, string> = {};
async function user(name: string) {
  users[name] ??= "";
  const id = await makeUser(name);
  users[name] = id;
  return id;
}
const as = (name: string) => {
  currentUser.value = {
    id: users[name],
    name,
    email: `${name}@example.com`,
    image: null,
    username: null,
  };
};

async function create(name = "Canvas") {
  const res = await collection.POST(
    new Request(`${ORIGIN}/api/projects`, {
      method: "POST",
      headers: { ...H, "content-type": "application/json" },
      body: JSON.stringify({
        name,
        canvasWidth: 640,
        canvasHeight: 480,
        backgroundColor: "#ffffff",
      }),
    }),
    noParams,
  );
  expect(res.status).toBe(201);
  return (await res.json()).project as { id: string; drawingStartedAt: string | null };
}

async function share(projectId: string, userId: string, role: "editor" | "viewer") {
  await Project.updateOne(
    { _id: new Types.ObjectId(projectId) },
    {
      $push: {
        collaborators: { userId: new Types.ObjectId(userId), role, addedBy: new Types.ObjectId() },
      },
    },
  );
}

const markStarted = (id: string, init: RequestInit = {}) =>
  started.POST(
    new Request(`${ORIGIN}/api/projects/${id}/drawing-started`, {
      method: "POST",
      headers: H,
      ...init,
    }),
    ctx(id),
  );

const patch = (id: string, body: unknown) =>
  item.PATCH(
    new Request(`${ORIGIN}/api/projects/${id}`, {
      method: "PATCH",
      headers: { ...H, "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    ctx(id),
  );

const stored = async (id: string) =>
  (await Project.findById(id).lean<{
    drawingStartedAt?: Date | null;
    updatedAt: Date;
    canvasWidth: number;
    backgroundColor: string;
  }>())!;

describe("F8: marking drawing as started", () => {
  beforeEach(async () => {
    await user("Ada");
    await user("Bob");
    await user("Vic");
    await user("Eve");
  });

  it("1. first notification sets the timestamp, without touching updatedAt", async () => {
    as("Ada");
    const p = await create();
    expect(p.drawingStartedAt).toBeNull();
    const before = await stored(p.id);
    const res = await markStarted(p.id);
    expect(res.status).toBe(200);
    const { drawingStartedAt } = await res.json();
    expect(new Date(drawingStartedAt).getTime()).toBeGreaterThan(0);
    const after = await stored(p.id);
    expect(after.drawingStartedAt?.toISOString()).toBe(drawingStartedAt);
    expect(after.updatedAt.getTime()).toBe(before.updatedAt.getTime());
    const get = await item.GET(
      new Request(`${ORIGIN}/api/projects/${p.id}`, { headers: H }),
      ctx(p.id),
    );
    expect((await get.json()).project.drawingStartedAt).toBe(drawingStartedAt);
  });

  it("2. repeated notifications are idempotent: same timestamp every time", async () => {
    as("Ada");
    const p = await create();
    const first = (await (await markStarted(p.id)).json()).drawingStartedAt;
    for (let i = 0; i < 3; i++) {
      const res = await markStarted(p.id);
      expect(res.status).toBe(200);
      expect((await res.json()).drawingStartedAt).toBe(first);
    }
  });

  it("3. concurrent notifications from several devices agree on one timestamp", async () => {
    as("Ada");
    const p = await create();
    const bob = users.Bob;
    await share(p.id, bob, "editor");
    const results = await Promise.all([
      ...Array.from({ length: 6 }, () => service.markDrawingStarted(users.Ada, p.id)),
      ...Array.from({ length: 6 }, () => service.markDrawingStarted(bob, p.id)),
    ]);
    const distinct = new Set(results.map((d) => d.toISOString()));
    expect(distinct.size).toBe(1);
    expect((await stored(p.id)).drawingStartedAt?.toISOString()).toBe([...distinct][0]);
  });

  it("4. unauthorized: signed out → 401; not a member, unknown or trashed → 404; nothing written", async () => {
    as("Ada");
    const p = await create();
    currentUser.value = null;
    expect((await markStarted(p.id)).status).toBe(401);
    as("Eve");
    expect((await markStarted(p.id)).status).toBe(404);
    expect((await markStarted(new Types.ObjectId().toString())).status).toBe(404);
    expect((await markStarted("not-an-id")).status).toBe(404); // existing rule: malformed ids look like missing ones
    as("Ada");
    await item.DELETE(
      new Request(`${ORIGIN}/api/projects/${p.id}`, { method: "DELETE", headers: H }),
      ctx(p.id),
    );
    expect((await markStarted(p.id)).status).toBe(404);
    expect((await stored(p.id)).drawingStartedAt ?? null).toBeNull();
  });

  it("5. a view-only collaborator can't mark it (403); an editor can", async () => {
    as("Ada");
    const p = await create();
    await share(p.id, users.Vic, "viewer");
    await share(p.id, users.Bob, "editor");
    as("Vic");
    const res = await markStarted(p.id);
    expect(res.status).toBe(403);
    expect((await res.json()).error.code).toBe("FORBIDDEN");
    expect((await stored(p.id)).drawingStartedAt ?? null).toBeNull();
    as("Bob");
    expect((await markStarted(p.id)).status).toBe(200);
  });

  it("carries no data: any request body is rejected before anything is written", async () => {
    as("Ada");
    const p = await create();
    const res = await markStarted(p.id, { body: new Uint8Array([1, 2, 3]) });
    expect(res.status).toBe(413);
    expect((await stored(p.id)).drawingStartedAt ?? null).toBeNull();
    const json = await markStarted(p.id, {
      body: JSON.stringify({ samples: "…" }),
      headers: { ...H, "content-type": "application/json" },
    });
    expect(json.status).toBe(413);
  });

  it("rejects cross-site requests like every other mutation", async () => {
    as("Ada");
    const p = await create();
    const res = await markStarted(p.id, {
      headers: { host: "localhost:3000", origin: "https://evil.example" },
    });
    expect(res.status).toBe(403);
    expect((await stored(p.id)).drawingStartedAt ?? null).toBeNull();
  });
});

describe("F8: canvas settings are frozen once drawing has started", () => {
  beforeEach(async () => {
    await user("Ada");
    await user("Bob");
  });

  it("8. before drawing starts, size and background change normally", async () => {
    as("Ada");
    const p = await create();
    const res = await patch(p.id, {
      canvasWidth: 1024,
      canvasHeight: 768,
      backgroundColor: "#112233",
      backgroundTransparent: true,
    });
    expect(res.status).toBe(200);
    expect((await res.json()).project).toMatchObject({
      canvasWidth: 1024,
      canvasHeight: 768,
      backgroundColor: "#112233",
      backgroundTransparent: true,
    });
  });

  it("6. after drawing starts, a size change is a clear 409 and nothing changes", async () => {
    as("Ada");
    const p = await create();
    await markStarted(p.id);
    const res = await patch(p.id, { canvasWidth: 1024, canvasHeight: 768 });
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error.code).toBe("CANVAS_LOCKED");
    expect(body.error.message).toBe(
      "The canvas size and background can't be changed after drawing has started on this canvas.",
    );
    expect((await stored(p.id)).canvasWidth).toBe(640);
  });

  it("7. after drawing starts, background color or transparency changes are 409 too (editor still 403, F17)", async () => {
    as("Ada");
    const p = await create();
    await share(p.id, users.Bob, "editor");
    await markStarted(p.id);
    for (const body of [
      { backgroundColor: "#000000" },
      { backgroundTransparent: true },
      { name: "x", backgroundColor: "#ffffff" },
    ]) {
      for (const [who, status] of [
        ["Ada", 409],
        ["Bob", 403],
      ] as const) {
        as(who);
        const res = await patch(p.id, body);
        expect(res.status, `${who} ${JSON.stringify(body)}`).toBe(status);
      }
    }
    expect((await stored(p.id)).backgroundColor).toBe("#ffffff");
  });

  it("other edits still work after drawing starts (rename, description)", async () => {
    as("Ada");
    const p = await create();
    await markStarted(p.id);
    const res = await patch(p.id, { name: "Renamed", description: "still editable" });
    expect(res.status).toBe(200);
    expect((await res.json()).project.name).toBe("Renamed");
  });

  it("existing permission checks still come first (an editor resizing gets 403, not 409)", async () => {
    as("Ada");
    const p = await create();
    await share(p.id, users.Bob, "editor");
    as("Bob");
    expect((await patch(p.id, { canvasWidth: 100, canvasHeight: 100 })).status).toBe(403);
  });

  it("a first save landing between the permission check and the write still blocks the resize (atomic)", async () => {
    as("Ada");
    const p = await create();
    const original = Project.findById.bind(Project);
    // The permission check reads the project (no flag yet); then, exactly before the write,
    // another device's notification sets the flag.
    const spy = vi.spyOn(Project, "findById").mockImplementationOnce(((id: unknown) => ({
      lean: async () => {
        const snapshot = await original(id as string).lean();
        await Project.collection.updateOne(
          { _id: new Types.ObjectId(p.id) },
          { $set: { drawingStartedAt: new Date() } },
        );
        return snapshot;
      },
    })) as never);
    const res = await patch(p.id, { canvasWidth: 1024, canvasHeight: 768 });
    spy.mockRestore();
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("CANVAS_LOCKED");
    expect((await stored(p.id)).canvasWidth).toBe(640);
  });

  it("a resize racing the first save never lands after the flag (smoke)", async () => {
    for (let round = 0; round < 8; round++) {
      as("Ada");
      const p = await create(`Race ${round}`);
      const [r] = await Promise.all([
        service.updateProject(users.Ada, p.id, { canvasWidth: 800, canvasHeight: 600 }).then(
          () => "resized",
          (e: { status?: number }) => (e.status === 409 ? "locked" : String(e)),
        ),
        service.markDrawingStarted(users.Ada, p.id),
      ]);
      const s = await stored(p.id);
      expect(s.drawingStartedAt).toBeTruthy();
      // Either the resize happened before the flag was set, or it was refused: never a
      // successful resize reported after drawing started.
      if (r === "locked") expect(s.canvasWidth).toBe(640);
      else expect(r).toBe("resized");
    }
  });
});

describe("F8: duplicates and existing behavior", () => {
  beforeEach(async () => {
    await user("Ada");
  });

  it("9. a duplicate starts without the flag and its canvas stays editable", async () => {
    as("Ada");
    const p = await create();
    await markStarted(p.id);
    const res = await duplicate.POST(
      new Request(`${ORIGIN}/api/projects/${p.id}/duplicate`, { method: "POST", headers: H }),
      ctx(p.id),
    );
    expect(res.status).toBe(201);
    const copy = (await res.json()).project;
    expect(copy.drawingStartedAt).toBeNull();
    expect((await stored(copy.id)).drawingStartedAt ?? null).toBeNull();
    expect((await patch(copy.id, { canvasWidth: 320, canvasHeight: 240 })).status).toBe(200);
  });

  it("projects created before this field existed behave as 'not started'", async () => {
    as("Ada");
    const p = await create();
    await Project.collection.updateOne(
      { _id: new Types.ObjectId(p.id) },
      { $unset: { drawingStartedAt: "" } },
    );
    const get = await item.GET(
      new Request(`${ORIGIN}/api/projects/${p.id}`, { headers: H }),
      ctx(p.id),
    );
    expect((await get.json()).project.drawingStartedAt).toBeNull();
    expect((await patch(p.id, { backgroundColor: "#abcdef" })).status).toBe(200);
    expect((await markStarted(p.id)).status).toBe(200);
  });

  it("10. a failed notification can be retried safely: the stored value never changes once set", async () => {
    as("Ada");
    const p = await create();
    // First attempt fails at the database (e.g. a transient outage).
    const spy = vi.spyOn(Project, "findOneAndUpdate").mockImplementationOnce(() => {
      throw new Error("simulated outage");
    });
    const failed = await markStarted(p.id);
    expect(failed.status).toBe(500);
    expect((await failed.json()).error.message).not.toContain("simulated");
    spy.mockRestore();
    expect((await stored(p.id)).drawingStartedAt ?? null).toBeNull();
    // Retry succeeds; later retries return the same value.
    const first = (await (await markStarted(p.id)).json()).drawingStartedAt;
    expect((await (await markStarted(p.id)).json()).drawingStartedAt).toBe(first);
  });
});

describe("F17: canvas background is owner-only", () => {
  beforeEach(async () => {
    await user("Ada");
    await user("Bob");
    await user("Vic");
  });

  async function shared() {
    as("Ada");
    const p = await create();
    await share(p.id, users.Bob, "editor");
    await share(p.id, users.Vic, "viewer");
    return p;
  }

  it("1. the owner can change the background before drawing starts", async () => {
    const p = await shared();
    as("Ada");
    const res = await patch(p.id, { backgroundColor: "#102030", backgroundTransparent: true });
    expect(res.status).toBe(200);
    expect((await res.json()).project).toMatchObject({
      backgroundColor: "#102030",
      backgroundTransparent: true,
    });
  });

  it("2. an editor cannot change the background before drawing starts", async () => {
    const p = await shared();
    as("Bob");
    for (const body of [{ backgroundColor: "#000000" }, { backgroundTransparent: true }]) {
      const res = await patch(p.id, body);
      expect(res.status, JSON.stringify(body)).toBe(403);
      expect((await res.json()).error).toMatchObject({
        code: "FORBIDDEN",
        message: "You don't have permission to do that",
      });
    }
    const s = await stored(p.id);
    expect(s.backgroundColor).toBe("#ffffff");
  });

  it("3. a viewer cannot change the background", async () => {
    const p = await shared();
    as("Vic");
    expect((await patch(p.id, { backgroundColor: "#000000" })).status).toBe(403);
    expect((await patch(p.id, { backgroundTransparent: true })).status).toBe(403);
    expect((await stored(p.id)).backgroundColor).toBe("#ffffff");
  });

  it("4. nobody can change the background after drawing starts", async () => {
    const p = await shared();
    as("Ada");
    expect((await markStarted(p.id)).status).toBe(200);
    for (const [who, status] of [
      ["Ada", 409],
      ["Bob", 403],
      ["Vic", 403],
    ] as const) {
      as(who);
      expect((await patch(p.id, { backgroundColor: "#000000" })).status, who).toBe(status);
    }
    expect((await stored(p.id)).backgroundColor).toBe("#ffffff");
  });

  it("5. an editor can still rename, edit the description and mark drawing started", async () => {
    const p = await shared();
    as("Bob");
    const res = await patch(p.id, { name: "Bob's title", description: "notes" });
    expect(res.status).toBe(200);
    expect((await res.json()).project).toMatchObject({ name: "Bob's title", description: "notes" });
    expect((await markStarted(p.id)).status).toBe(200);
    expect((await patch(p.id, { description: "after start" })).status).toBe(200);
  });

  it("6. the owner can still rename after drawing starts", async () => {
    const p = await shared();
    as("Ada");
    await markStarted(p.id);
    const res = await patch(p.id, { name: "Final name" });
    expect(res.status).toBe(200);
    expect((await res.json()).project.name).toBe("Final name");
  });

  it("7. mixed requests can't bypass the check, and nothing in them is written", async () => {
    const p = await shared();
    as("Bob");
    for (const body of [
      { name: "sneaky", backgroundColor: "#000000" },
      { description: "sneaky", backgroundTransparent: true },
      { name: "sneaky", description: "sneaky", backgroundColor: "#000000" },
      { name: "sneaky", canvasWidth: 100, canvasHeight: 100 },
    ]) {
      const res = await patch(p.id, body);
      expect(res.status, JSON.stringify(body)).toBe(403);
    }
    as("Vic");
    expect((await patch(p.id, { name: "sneaky", backgroundColor: "#000000" })).status).toBe(403);
    const s = await Project.findById(p.id).lean<{ name: string; description: string }>();
    expect(s?.name).toBe("Canvas");
    expect(s?.description ?? "").toBe("");
    expect((await stored(p.id)).backgroundColor).toBe("#ffffff");
    expect((await stored(p.id)).canvasWidth).toBe(640);
  });

  it("8. a first save landing between the check and the write still blocks the owner's background change (atomic)", async () => {
    const p = await shared();
    as("Ada");
    const original = Project.findById.bind(Project);
    const spy = vi.spyOn(Project, "findById").mockImplementationOnce(((id: unknown) => ({
      lean: async () => {
        const snapshot = await original(id as string).lean();
        await Project.collection.updateOne(
          { _id: new Types.ObjectId(p.id) },
          { $set: { drawingStartedAt: new Date() } },
        );
        return snapshot;
      },
    })) as never);
    const res = await patch(p.id, { name: "renamed too", backgroundColor: "#000000" });
    spy.mockRestore();
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("CANVAS_LOCKED");
    const s = await Project.findById(p.id).lean<{ name: string; backgroundColor: string }>();
    expect(s).toMatchObject({ name: "Canvas", backgroundColor: "#ffffff" });
  });
});
