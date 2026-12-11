import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Types } from "mongoose";
import {
  createProject,
  deleteProject,
  duplicateProject,
  getProject,
  listProjects,
  markOpened,
  purgeProject,
} from "@/lib/projects/service";
import { Project } from "@/models/Project";
import { ProjectOpen } from "@/models/ProjectOpen";
import { makeUser, startReplSet } from "./helpers/replset";

/** F2: "Recently opened" is per user; opening never writes to the shared project. */

let db: Awaited<ReturnType<typeof startReplSet>>;
beforeAll(async () => (db = await startReplSet("recent_test")));
afterAll(async () => db?.stop());
beforeEach(async () => db.reset());

const input = (name: string) => ({ name, canvasWidth: 800, canvasHeight: 600 });
const tick = () => new Promise((r) => setTimeout(r, 5));

async function share(projectId: string, userId: string, role: "editor" | "viewer") {
  await Project.updateOne(
    { _id: projectId },
    { $push: { collaborators: { userId, role, addedBy: new Types.ObjectId() } } },
  );
}

async function recent(userId: string, limit = 10) {
  return (await listProjects(userId, { sort: "opened", limit: String(limit) })).items.map(
    (p) => p.name,
  );
}

describe("recently opened (per user)", () => {
  it("owner opening their own canvas moves it to the top of their list", async () => {
    const ada = await makeUser("Ada");
    const a = await createProject(ada, input("A"));
    await tick();
    await createProject(ada, input("B"));
    await tick();
    expect(await recent(ada)).toEqual(["B", "A"]); // created canvases count as opened
    await markOpened(ada, a.id);
    expect(await recent(ada)).toEqual(["A", "B"]);
    expect((await getProject(ada, a.id)).lastOpenedAt).not.toBeNull();
  });

  it("a collaborator opening a shared canvas updates only their own list, never the project", async () => {
    const ada = await makeUser("Ada");
    const ed = await makeUser("Ed");
    const shared = await createProject(ada, input("Shared"));
    await tick();
    await createProject(ada, input("Newer"));
    await share(shared.id, ed, "editor");
    const before = await Project.findById(shared.id).lean();

    await tick();
    await markOpened(ed, shared.id);

    expect(await recent(ed)).toEqual(["Shared"]);
    expect(await recent(ada)).toEqual(["Newer", "Shared"]); // owner's order unchanged
    const after = await Project.findById(shared.id).lean();
    expect(after!.updatedAt.getTime()).toBe(before!.updatedAt.getTime());
    expect(after).not.toHaveProperty("lastOpenedAt");
    // Each user sees their own last-open time.
    const edOpen = await ProjectOpen.findOne({ userId: ed, projectId: shared.id }).lean();
    const adaOpen = await ProjectOpen.findOne({ userId: ada, projectId: shared.id }).lean();
    expect(edOpen!.openedAt.getTime()).toBeGreaterThan(adaOpen!.openedAt.getTime());
    expect((await getProject(ed, shared.id)).lastOpenedAt).toBe(edOpen!.openedAt.toISOString());
    expect((await getProject(ada, shared.id)).lastOpenedAt).toBe(adaOpen!.openedAt.toISOString());
  });

  it("a view-only collaborator can open (and it's recorded for them only)", async () => {
    const ada = await makeUser("Ada");
    const vi = await makeUser("Vi");
    const p = await createProject(ada, input("Gallery"));
    await share(p.id, vi, "viewer");
    await markOpened(vi, p.id);
    expect(await recent(vi)).toEqual(["Gallery"]);
    expect(await ProjectOpen.countDocuments({ projectId: p.id })).toBe(2); // Ada (create) + Vi
    // Strangers can't record opens, and gain no access by trying.
    const st = await makeUser("St");
    await expect(markOpened(st, p.id)).rejects.toMatchObject({ status: 404 });
    expect(await recent(st)).toEqual([]);
  });

  it("one user's activity never affects another user's list", async () => {
    const ada = await makeUser("Ada");
    const bob = await makeUser("Bob");
    const a1 = await createProject(ada, input("Ada 1"));
    await tick();
    await createProject(ada, input("Ada 2"));
    const b1 = await createProject(bob, input("Bob 1"));
    await share(a1.id, bob, "viewer");
    await share(b1.id, ada, "editor");

    await tick();
    await markOpened(bob, a1.id); // Bob opens Ada's
    expect(await recent(ada)).toEqual(["Ada 2", "Ada 1"]);
    await tick();
    await markOpened(ada, b1.id); // Ada opens Bob's
    expect(await recent(ada)).toEqual(["Bob 1", "Ada 2", "Ada 1"]);
    expect(await recent(bob)).toEqual(["Ada 1", "Bob 1"]);
  });

  it("paginates in most-recent-first order without duplicates or gaps", async () => {
    const ada = await makeUser("Ada");
    const ids: string[] = [];
    for (let i = 0; i < 9; i++) {
      ids.push((await createProject(ada, input(`P${i}`))).id);
      await tick();
    }
    // Re-open some in a new order: P2, P7, P0 become most recent (P0 newest).
    for (const i of [2, 7, 0]) {
      await markOpened(ada, ids[i]);
      await tick();
    }
    const expected = ["P0", "P7", "P2", "P8", "P6", "P5", "P4", "P3", "P1"];
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = await listProjects(ada, { sort: "opened", limit: "4", cursor });
      seen.push(...page.items.map((p) => p.name));
      cursor = page.nextCursor ?? undefined;
      pages++;
    } while (cursor);
    expect(seen).toEqual(expected);
    expect(pages).toBe(3);
  });

  it("fills pages past records of inaccessible projects", async () => {
    const ada = await makeUser("Ada");
    const bob = await makeUser("Bob");
    const mine = await createProject(ada, input("Mine"));
    await tick();
    // Ada opened several of Bob's canvases, then lost access to them.
    for (let i = 0; i < 6; i++) {
      const b = await createProject(bob, input(`Bob ${i}`));
      await share(b.id, ada, "viewer");
      await markOpened(ada, b.id);
      await Project.updateOne({ _id: b.id }, { $set: { collaborators: [] } });
      await tick();
    }
    expect(await recent(ada, 2)).toEqual(["Mine"]);
    expect(mine.id).toBeTruthy();
  });

  it("excludes trashed and permanently deleted projects, and cleans up on purge", async () => {
    const ada = await makeUser("Ada");
    const ed = await makeUser("Ed");
    const keep = await createProject(ada, input("Keep"));
    const gone = await createProject(ada, input("Gone"));
    await share(gone.id, ed, "editor");
    await markOpened(ed, gone.id);
    await markOpened(ada, gone.id);

    await deleteProject(ada, gone.id);
    expect(await recent(ada)).toEqual(["Keep"]);
    expect(await recent(ed)).toEqual([]);

    await purgeProject(ada, gone.id);
    expect(await ProjectOpen.countDocuments({ projectId: gone.id })).toBe(0);
    expect(await recent(ada)).toEqual(["Keep"]);
    expect(keep.id).toBeTruthy();
  });

  it("counts a duplicate as opened by the person who made it, and handles racing opens", async () => {
    const ada = await makeUser("Ada");
    const p = await createProject(ada, input("Orig"));
    await tick();
    await duplicateProject(ada, p.id, undefined);
    expect(await recent(ada)).toEqual(["Orig (copy)", "Orig"]);
    // Concurrent first-time opens by a new collaborator create exactly one record.
    const ed = await makeUser("Ed");
    await share(p.id, ed, "viewer");
    await Promise.all(Array.from({ length: 10 }, () => markOpened(ed, p.id)));
    expect(await ProjectOpen.countDocuments({ userId: ed, projectId: p.id })).toBe(1);
  });
});
