import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Types } from "mongoose";
import { ApiError } from "@/lib/api/errors";
import { MAX_PROJECTS_PER_USER } from "@/lib/projects/constants";
import {
  createProject,
  deleteProject,
  duplicateProject,
  getProject,
  getQuota,
  listProjects,
  markOpened,
  openThumbnail,
  purgeProject,
  renameProject,
  restoreProject,
  setThumbnail,
  sniffImageType,
  updateProject,
} from "@/lib/projects/service";
import { storage } from "@/lib/storage";
import { Project } from "@/models/Project";
import { User } from "@/models/User";
import { makeUser, PNG_BYTES, startReplSet, WEBP_BYTES } from "./helpers/replset";

let db: Awaited<ReturnType<typeof startReplSet>>;
beforeAll(async () => (db = await startReplSet("service_test")));
afterAll(async () => db?.stop());
beforeEach(async () => db.reset());

const input = (name = "Canvas", extra: Record<string, unknown> = {}) => ({
  name,
  canvasWidth: 1920,
  canvasHeight: 1080,
  ...extra,
});

async function expectApiError(p: Promise<unknown>, status: number, code?: string) {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(ApiError);
  expect((err as ApiError).status).toBe(status);
  if (code) expect((err as ApiError).code).toBe(code);
}

async function share(projectId: string, userId: string, role: "editor" | "viewer") {
  await Project.updateOne(
    { _id: projectId },
    { $push: { collaborators: { userId, role, addedBy: new Types.ObjectId() } } },
  );
}

describe("create", () => {
  it("creates a project owned by the caller and counts it", async () => {
    const ada = await makeUser("Ada");
    const p = await createProject(ada, input("Sunset", { backgroundColor: "#FF0000" }));
    expect(p).toMatchObject({
      name: "Sunset",
      role: "owner",
      backgroundColor: "#ff0000",
      canvasWidth: 1920,
      thumbnailUrl: null,
      collaboratorCount: 0,
    });
    expect(p.owner).toMatchObject({ id: ada, name: "Ada" });
    expect(p.lastEditedBy?.id).toBe(ada);
    expect(await getQuota(ada)).toEqual({ used: 1, limit: MAX_PROJECTS_PER_USER });
  });

  it("rejects invalid input with a ZodError and creates nothing", async () => {
    const ada = await makeUser();
    await expect(createProject(ada, input("", {}))).rejects.toThrow();
    await expect(
      createProject(ada, { ...input(), ownerId: new Types.ObjectId() }),
    ).rejects.toThrow();
    expect(await Project.countDocuments()).toBe(0);
    expect((await getQuota(ada)).used).toBe(0);
  });

  it(`enforces the ${MAX_PROJECTS_PER_USER}-project limit`, async () => {
    const ada = await makeUser("Ada", MAX_PROJECTS_PER_USER - 1);
    await createProject(ada, input("Last one"));
    await expectApiError(createProject(ada, input("One too many")), 409, "PROJECT_LIMIT_REACHED");
    expect((await getQuota(ada)).used).toBe(MAX_PROJECTS_PER_USER);
    expect(await Project.countDocuments({ ownerId: ada })).toBe(1);
  });

  it("is safe under concurrent creation: never exceeds the limit", async () => {
    const ada = await makeUser("Ada", MAX_PROJECTS_PER_USER - 5);
    const results = await Promise.allSettled(
      Array.from({ length: 25 }, (_, i) => createProject(ada, input(`Race ${i}`))),
    );
    const ok = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected") as PromiseRejectedResult[];
    expect(ok).toHaveLength(5);
    expect(rejected).toHaveLength(20);
    for (const r of rejected) expect((r.reason as ApiError).code).toBe("PROJECT_LIMIT_REACHED");
    expect(await Project.countDocuments({ ownerId: ada })).toBe(5);
    expect((await getQuota(ada)).used).toBe(MAX_PROJECTS_PER_USER);
  });

  it("fills an empty account to exactly the limit under heavy concurrency", async () => {
    const ada = await makeUser("Ada");
    const results = await Promise.allSettled(
      Array.from({ length: MAX_PROJECTS_PER_USER + 20 }, (_, i) =>
        createProject(ada, input(`P${i}`)),
      ),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(MAX_PROJECTS_PER_USER);
    expect(await Project.countDocuments({ ownerId: ada })).toBe(MAX_PROJECTS_PER_USER);
    const u = await User.findById(ada).lean();
    expect(u?.projectCount).toBe(MAX_PROJECTS_PER_USER);
  });

  it("does not count other users' projects toward my limit", async () => {
    const ada = await makeUser("Ada", MAX_PROJECTS_PER_USER);
    const bob = await makeUser("Bob");
    await expectApiError(createProject(ada, input()), 409);
    await expect(createProject(bob, input())).resolves.toBeTruthy();
  });
});

describe("read, list, search, sort, paginate", () => {
  it("lists only projects the caller owns or collaborates on", async () => {
    const ada = await makeUser("Ada");
    const bob = await makeUser("Bob");
    const mine = await createProject(ada, input("Mine"));
    const bobs = await createProject(bob, input("Bob private"));
    const shared = await createProject(bob, input("Bob shared"));
    await share(shared.id, ada, "viewer");

    const all = await listProjects(ada, {});
    expect(all.items.map((p) => p.name).sort()).toEqual(["Bob shared", "Mine"]);
    expect(all.items.find((p) => p.id === shared.id)?.role).toBe("viewer");
    expect(all.items.find((p) => p.id === shared.id)?.owner.name).toBe("Bob");

    expect((await listProjects(ada, { scope: "owned" })).items.map((p) => p.id)).toEqual([mine.id]);
    expect((await listProjects(ada, { scope: "shared" })).items.map((p) => p.id)).toEqual([
      shared.id,
    ]);
    await expectApiError(getProject(ada, bobs.id), 404);
    await expectApiError(getProject(ada, "not-an-id"), 404);
  });

  it("groups a side-by-side room's drawings on your own canvas, even after the room expired", async () => {
    const ada = await makeUser("Ada");
    const bob = await makeUser("Bob");
    const cy = await makeUser("Cy");
    const roomId = new Types.ObjectId();
    const mine = await createProject(ada, input("Ada's"));
    const bobs = await createProject(bob, input("Bob's"));
    const cys = await createProject(cy, input("Cy's"));
    for (const id of [mine.id, bobs.id, cys.id])
      await Project.updateOne({ _id: id }, { $set: { roomId, roomMode: "side-by-side" } });
    await share(bobs.id, ada, "viewer");
    await share(cys.id, ada, "viewer");
    await share(mine.id, bob, "viewer");

    const items = (await listProjects(ada, {})).items;
    expect(items.map((p) => p.name)).toEqual(["Ada's"]); // one card
    const group = items[0].group!;
    expect(group.map((m) => [m.name, m.mine])).toEqual([
      ["Ada", true],
      ["Bob", false],
      ["Cy", false],
    ]);
    expect(group.every((m) => m.color.startsWith("#"))).toBe(true);
    // Opening it carries the group too; theirs stay view-only.
    expect((await getProject(ada, mine.id)).group).toHaveLength(3);
    expect((await getProject(ada, bobs.id)).role).toBe("viewer");
    expect((await getProject(ada, bobs.id)).group).toBeNull();
    // Bob sees his own group from his side (he can see Ada's, not Cy's).
    const bobGroup = (await listProjects(bob, {})).items[0].group!;
    expect(bobGroup.map((m) => m.name)).toEqual(["Bob", "Ada"]);

    // Other room kinds (a battle) stay a single canvas.
    const battle = new Types.ObjectId();
    const b1 = await createProject(ada, input("Ada battle"));
    const b2 = await createProject(bob, input("Bob battle"));
    for (const id of [b1.id, b2.id])
      await Project.updateOne({ _id: id }, { $set: { roomId: battle } });
    await share(b2.id, ada, "viewer");
    expect((await getProject(ada, b1.id)).group).toBeNull();
  });

  it("keeps friends' room drawings you only watched out of All canvases", async () => {
    const ada = await makeUser("Ada");
    const bob = await makeUser("Bob");
    const roomId = new Types.ObjectId();
    const watched = await createProject(bob, input("Bob's battle drawing"));
    const together = await createProject(bob, input("Shared room canvas"));
    for (const id of [watched.id, together.id])
      await Project.updateOne({ _id: id }, { $set: { roomId } });
    await share(watched.id, ada, "viewer");
    await share(together.id, ada, "editor");
    const mine = await createProject(ada, input("Ada's battle drawing"));
    await Project.updateOne({ _id: mine.id }, { $set: { roomId } });

    const all = (await listProjects(ada, {})).items.map((p) => p.name).sort();
    expect(all).toEqual(["Ada's battle drawing", "Shared room canvas"]);
    const recent = (await listProjects(ada, { sort: "opened" })).items.map((p) => p.name);
    expect(recent).not.toContain("Bob's battle drawing");
    // Still there for those who look for it: under "Shared with me", the room's drawings
    // shared with Ada are one card that carries both.
    const shared = (await listProjects(ada, { scope: "shared" })).items;
    expect(shared).toHaveLength(1);
    expect(shared[0].group?.map((m) => m.id).sort()).toEqual([watched.id, together.id].sort());
  });

  it("searches case-insensitively and treats regex characters literally", async () => {
    const ada = await makeUser();
    for (const n of ["Forest study", "forest night", "Ocean", "a.b (draft)", "axb"]) {
      await createProject(ada, input(n));
    }
    const names = async (q: string) =>
      (await listProjects(ada, { q, sort: "name" })).items.map((p) => p.name);
    expect(await names("FOREST")).toEqual(
      ["Forest study", "forest night"].sort((a, b) => a.localeCompare(b)),
    );
    expect(await names("a.b")).toEqual(["a.b (draft)"]);
    expect(await names("(draft")).toEqual(["a.b (draft)"]);
    expect(await names(".*")).toEqual([]);
  });

  it("sorts by name (case-insensitive), created and updated", async () => {
    const ada = await makeUser();
    const b = await createProject(ada, input("banana"));
    await createProject(ada, input("Apple"));
    await createProject(ada, input("cherry"));
    const byName = (await listProjects(ada, { sort: "name" })).items.map((p) => p.name);
    expect(byName).toEqual(["Apple", "banana", "cherry"]);
    const byCreated = (await listProjects(ada, { sort: "created" })).items.map((p) => p.name);
    expect(byCreated).toEqual(["cherry", "Apple", "banana"]);
    await renameProject(ada, b.id, { name: "banana split" });
    const byUpdated = (await listProjects(ada, { sort: "updated" })).items.map((p) => p.name);
    expect(byUpdated[0]).toBe("banana split");
  });

  it("paginates with stable cursors without duplicates or gaps", async () => {
    const ada = await makeUser();
    const { setBillingSnapshot } = await import("@/lib/billing/gate");
    await setBillingSnapshot(new Types.ObjectId(ada), {
      plan: "pro_monthly",
      proUntil: new Date(Date.now() + 86_400_000),
    });
    for (let i = 0; i < 23; i++) await createProject(ada, input(`P${String(i).padStart(2, "0")}`));
    for (const sort of ["updated", "created", "name"] as const) {
      const seen: string[] = [];
      let cursor: string | undefined;
      let pages = 0;
      do {
        const page = await listProjects(ada, { sort, limit: "5", cursor });
        seen.push(...page.items.map((p) => p.id));
        cursor = page.nextCursor ?? undefined;
        pages++;
      } while (cursor);
      expect(pages).toBe(5);
      expect(new Set(seen).size).toBe(23);
    }
  });

  it("rejects tampered cursors (details in cursor.test.ts)", async () => {
    const ada = await makeUser();
    const evil = Buffer.from(JSON.stringify({ v: { $gt: "" }, id: "x" })).toString("base64url");
    await expectApiError(listProjects(ada, { cursor: evil }), 400);
  });

  it("ignores NoSQL operator injection in query values", async () => {
    const ada = await makeUser();
    const bob = await makeUser("Bob");
    await createProject(bob, input("Bob secret"));
    // q must be a string; objects are rejected by validation, not interpreted.
    await expect(listProjects(ada, { q: { $ne: null } })).rejects.toThrow();
    expect((await listProjects(ada, { q: "$ne" })).items).toHaveLength(0);
  });
});

describe("update and rename", () => {
  it("lets owners and editors rename; viewers and strangers cannot", async () => {
    const ada = await makeUser("Ada");
    const ed = await makeUser("Ed");
    const vi = await makeUser("Vi");
    const st = await makeUser("St");
    const p = await createProject(ada, input("Original"));
    await share(p.id, ed, "editor");
    await share(p.id, vi, "viewer");

    const renamed = await renameProject(ed, p.id, { name: "Edited by Ed" });
    expect(renamed.name).toBe("Edited by Ed");
    expect(renamed.lastEditedBy?.name).toBe("Ed");
    await expectApiError(renameProject(vi, p.id, { name: "Nope" }), 403);
    await expectApiError(renameProject(st, p.id, { name: "Nope" }), 404);
    expect((await getProject(ada, p.id)).name).toBe("Edited by Ed");
  });

  it("restricts canvas resize to the owner and validates updates", async () => {
    const ada = await makeUser("Ada");
    const ed = await makeUser("Ed");
    const p = await createProject(ada, input());
    await share(p.id, ed, "editor");
    await expectApiError(updateProject(ed, p.id, { canvasWidth: 800, canvasHeight: 600 }), 403);
    const resized = await updateProject(ada, p.id, { canvasWidth: 800, canvasHeight: 600 });
    expect([resized.canvasWidth, resized.canvasHeight]).toEqual([800, 600]);
    // F17: background is owner-only, like resize.
    await expectApiError(updateProject(ed, p.id, { backgroundTransparent: true }), 403);
    const bg = await updateProject(ada, p.id, { backgroundTransparent: true });
    expect(bg.backgroundTransparent).toBe(true);
    await expect(updateProject(ada, p.id, { ownerId: ed })).rejects.toThrow();
    expect((await Project.findById(p.id).lean())?.ownerId.toString()).toBe(ada);
  });

  it("opening updates the user's lastOpenedAt but not the project's updatedAt", async () => {
    const ada = await makeUser();
    const p = await createProject(ada, input());
    await new Promise((r) => setTimeout(r, 15));
    await markOpened(ada, p.id);
    const after = await getProject(ada, p.id);
    expect(after.updatedAt).toBe(p.updatedAt);
    expect(new Date(after.lastOpenedAt!).getTime()).toBeGreaterThan(
      new Date(p.updatedAt).getTime(),
    );
  });
});

describe("duplicate", () => {
  it("copies settings into the caller's canvases, private and counted", async () => {
    const ada = await makeUser("Ada");
    const bob = await makeUser("Bob");
    const src = await createProject(
      ada,
      input("Poster", { backgroundColor: "#123456", description: "d" }),
    );
    await share(src.id, bob, "viewer");
    await setThumbnail(ada, src.id, PNG_BYTES);

    const copy = await duplicateProject(bob, src.id, undefined);
    expect(copy).toMatchObject({
      name: "Poster (copy)",
      role: "owner",
      backgroundColor: "#123456",
      description: "d",
      canvasWidth: 1920,
      collaboratorCount: 0,
    });
    expect(copy.owner.id).toBe(bob);
    expect(copy.id).not.toBe(src.id);
    expect((await getQuota(bob)).used).toBe(1);
    expect((await getQuota(ada)).used).toBe(1);

    // The source thumbnail (which may show artwork) is not copied: artwork isn't copied
    // until Phase 6. The copy has no thumbnail and no files of its own yet.
    expect(copy.thumbnailUrl).toBeNull();
    expect((await Project.findById(copy.id).lean())?.thumbnailFileId).toBeNull();
    expect(await storage.listByProject("thumbnails", copy.id)).toHaveLength(0);
    expect(await storage.listByProject("thumbnails", src.id)).toHaveLength(1);
  });

  it("supports a custom name, truncates long names, and respects limits and access", async () => {
    const ada = await makeUser("Ada");
    const st = await makeUser("St", 0);
    const long = await createProject(ada, input("x".repeat(120)));
    const copy = await duplicateProject(ada, long.id, undefined);
    expect(copy.name.length).toBeLessThanOrEqual(120);
    expect(copy.name.endsWith(" (copy)")).toBe(true);
    expect((await duplicateProject(ada, long.id, { name: "Named" })).name).toBe("Named");
    await expectApiError(duplicateProject(st, long.id, undefined), 404);

    await User.updateOne({ _id: ada }, { $set: { projectCount: MAX_PROJECTS_PER_USER } });
    await expectApiError(duplicateProject(ada, long.id, undefined), 409, "PROJECT_LIMIT_REACHED");
  });

  it("blocks collaborators when duplication is disabled", async () => {
    const ada = await makeUser("Ada");
    const ed = await makeUser("Ed");
    const p = await createProject(ada, input());
    await share(p.id, ed, "editor");
    await Project.updateOne(
      { _id: p.id },
      { $set: { "permissions.collaboratorsCanDuplicate": false } },
    );
    await expectApiError(duplicateProject(ed, p.id, undefined), 403);
  });
});

describe("delete, restore, purge", () => {
  it("soft-deletes (owner only), frees a slot, and hides the project from the canvases page", async () => {
    const ada = await makeUser("Ada");
    const ed = await makeUser("Ed");
    const p = await createProject(ada, input("Temp"));
    await share(p.id, ed, "editor");
    await expectApiError(deleteProject(ed, p.id), 403);

    await deleteProject(ada, p.id);
    expect((await getQuota(ada)).used).toBe(0);
    expect((await listProjects(ada, {})).items).toHaveLength(0);
    expect((await listProjects(ed, {})).items).toHaveLength(0);
    expect((await listProjects(ada, { scope: "trash" })).items.map((x) => x.id)).toEqual([p.id]);
    await expectApiError(getProject(ada, p.id), 404);
    // Still stored: deletion is recoverable.
    expect(await Project.countDocuments({ _id: p.id })).toBe(1);
  });

  it("double delete does not release two slots", async () => {
    const ada = await makeUser("Ada");
    await createProject(ada, input("Keep"));
    const p = await createProject(ada, input("Temp"));
    await Promise.allSettled([deleteProject(ada, p.id), deleteProject(ada, p.id)]);
    expect((await getQuota(ada)).used).toBe(1);
  });

  it("restores (needs a free slot) and purges only from trash", async () => {
    const ada = await makeUser("Ada");
    const p = await createProject(ada, input("Phoenix"));
    await setThumbnail(ada, p.id, WEBP_BYTES);
    const fileId = (await Project.findById(p.id).lean())!.thumbnailFileId!.toString();

    await expectApiError(purgeProject(ada, p.id), 409);
    await deleteProject(ada, p.id);

    await User.updateOne({ _id: ada }, { $set: { projectCount: MAX_PROJECTS_PER_USER } });
    await expectApiError(restoreProject(ada, p.id), 409, "PROJECT_LIMIT_REACHED");
    await User.updateOne({ _id: ada }, { $set: { projectCount: 0 } });

    const restored = await restoreProject(ada, p.id);
    expect(restored.deletedAt).toBeNull();
    expect((await getQuota(ada)).used).toBe(1);

    await deleteProject(ada, p.id);
    await purgeProject(ada, p.id);
    expect(await Project.countDocuments({ _id: p.id })).toBe(0);
    expect(await storage.stat("thumbnails", fileId)).toBeNull();
  });
});

describe("thumbnails", () => {
  it("accepts PNG/WebP by magic bytes, replaces old files, and authorizes reads", async () => {
    expect(sniffImageType(PNG_BYTES)).toBe("image/png");
    expect(sniffImageType(WEBP_BYTES)).toBe("image/webp");
    expect(sniffImageType(new TextEncoder().encode("<svg onload=alert(1)>"))).toBeNull();

    const ada = await makeUser("Ada");
    const vi = await makeUser("Vi");
    const st = await makeUser("St");
    const p = await createProject(ada, input());
    await share(p.id, vi, "viewer");

    await expectApiError(setThumbnail(ada, p.id, new TextEncoder().encode("<html>")), 400);
    await expectApiError(setThumbnail(ada, p.id, new Uint8Array(300 * 1024).fill(1)), 413);
    await expectApiError(setThumbnail(vi, p.id, PNG_BYTES), 403);

    const beforeUpload = await getProject(ada, p.id);
    const first = await setThumbnail(ada, p.id, PNG_BYTES);
    const firstId = (await Project.findById(p.id).lean())!.thumbnailFileId!.toString();
    expect(first.thumbnailUrl).toContain(`/api/projects/${p.id}/thumbnail?v=`);
    expect(first.updatedAt).toBe(beforeUpload.updatedAt); // thumbnails don't count as edits

    await setThumbnail(ada, p.id, WEBP_BYTES);
    expect(await storage.stat("thumbnails", firstId)).toBeNull();

    const { stat } = await openThumbnail(vi, p.id);
    expect(stat.metadata.contentType).toBe("image/webp");
    await expectApiError(openThumbnail(st, p.id), 404);
  });
});
