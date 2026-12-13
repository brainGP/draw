import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Types } from "mongoose";
import { Project } from "@/models/Project";
import { startReplSet } from "./helpers/replset";

let db: Awaited<ReturnType<typeof startReplSet>>;
beforeAll(async () => (db = await startReplSet("model_test")));
afterAll(async () => db?.stop());
beforeEach(async () => db.reset());

const base = () => ({
  ownerId: new Types.ObjectId(),
  name: "Sketch",
  canvasWidth: 1920,
  canvasHeight: 1080,
});

describe("Project model", () => {
  it("applies defaults", async () => {
    const p = await Project.create(base());
    expect(p.backgroundColor).toBe("#ffffff");
    expect(p.backgroundTransparent).toBe(false);
    expect(p.collaborators).toHaveLength(0);
    expect(p.permissions?.linkAccess).toBe("none");
    expect(p.permissions?.collaboratorsCanDuplicate).toBe(true);
    expect(p.deletedAt).toBeNull();
    expect(p.thumbnailFileId).toBeNull();
    expect(p.createdAt).toBeInstanceOf(Date);
  });

  it.each([
    [{ name: "" }, "name"],
    [{ name: "x".repeat(121) }, "name"],
    [{ canvasWidth: 15 }, "canvasWidth"],
    [{ canvasHeight: 8193 }, "canvasHeight"],
    [{ canvasWidth: 100.5 }, "canvasWidth"],
    [{ backgroundColor: "red" }, "backgroundColor"],
    [{ ownerId: undefined }, "ownerId"],
  ])("rejects invalid %o", async (patch, path) => {
    const err = await Project.create({ ...base(), ...patch }).catch((e) => e);
    expect(err?.errors?.[path]).toBeTruthy();
  });

  it("caps collaborators at 50 and only allows editor/viewer roles", async () => {
    const c = (role: string) => ({
      userId: new Types.ObjectId(),
      role,
      addedBy: new Types.ObjectId(),
    });
    const tooMany = await Project.create({
      ...base(),
      collaborators: Array.from({ length: 51 }, () => c("viewer")),
    }).catch((e) => e);
    expect(tooMany?.errors?.collaborators).toBeTruthy();
    const badRole = await Project.create({ ...base(), collaborators: [c("owner")] }).catch(
      (e) => e,
    );
    expect(badRole?.name).toBe("ValidationError");
  });

  it("has the canvases-page indexes (one per sort order + shared lookup)", async () => {
    const keys = (await Project.collection.indexes()).map((i) => JSON.stringify(i.key));
    expect(keys).toEqual(
      expect.arrayContaining([
        JSON.stringify({ ownerId: 1, deletedAt: 1, updatedAt: -1, _id: -1 }),
        JSON.stringify({ ownerId: 1, deletedAt: 1, createdAt: -1, _id: -1 }),
        JSON.stringify({ ownerId: 1, deletedAt: 1, name: 1, _id: 1 }),
        JSON.stringify({ "collaborators.userId": 1, deletedAt: 1, updatedAt: -1 }),
      ]),
    );
    const nameIdx = (await Project.collection.indexes()).find((i) => i.key.name === 1);
    expect(nameIdx?.collation?.strength).toBe(2);
  });
});
