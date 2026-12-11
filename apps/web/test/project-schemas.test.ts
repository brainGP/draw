import { describe, expect, it } from "vitest";
import { can, roleFor } from "@/lib/projects/authz";
import {
  CreateProjectInput,
  ListProjectsQuery,
  RenameProjectInput,
  UpdateProjectInput,
} from "@/lib/projects/schemas";

const valid = { name: "  My canvas ", canvasWidth: 2048, canvasHeight: 2048 };

describe("CreateProjectInput", () => {
  it("trims, defaults and normalizes", () => {
    const v = CreateProjectInput.parse({ ...valid, backgroundColor: "#AABBCC" });
    expect(v).toMatchObject({
      name: "My canvas",
      backgroundColor: "#aabbcc",
      backgroundTransparent: false,
      description: "",
    });
  });
  it.each([
    [{ name: "" }],
    [{ name: "   " }],
    [{ name: "bad\u0000name" }],
    [{ name: "x".repeat(121) }],
    [{ canvasWidth: 0 }],
    [{ canvasWidth: 8193 }],
    [{ canvasWidth: "2048" }],
    [{ canvasWidth: 1000.5 }],
    [{ canvasWidth: 8192, canvasHeight: 8192 }], // 67 MP > 50 MP
    [{ backgroundColor: "white" }],
    [{ backgroundColor: { $gt: "" } }],
    [{ name: { $ne: null } }],
    [{ ownerId: "someone-else" }], // unknown keys are rejected (strict)
  ])("rejects %o", (patch) => {
    expect(CreateProjectInput.safeParse({ ...valid, ...patch }).success).toBe(false);
  });
});

describe("UpdateProjectInput / RenameProjectInput", () => {
  it("requires at least one field and paired dimensions", () => {
    expect(UpdateProjectInput.safeParse({}).success).toBe(false);
    expect(UpdateProjectInput.safeParse({ canvasWidth: 100 }).success).toBe(false);
    expect(UpdateProjectInput.safeParse({ canvasWidth: 100, canvasHeight: 100 }).success).toBe(
      true,
    );
    expect(UpdateProjectInput.safeParse({ backgroundTransparent: true }).success).toBe(true);
  });
  it("rename accepts only a valid name", () => {
    expect(RenameProjectInput.safeParse({ name: "New" }).success).toBe(true);
    expect(RenameProjectInput.safeParse({ name: "New", ownerId: "x" }).success).toBe(false);
  });
});

describe("ListProjectsQuery", () => {
  it("parses URL params with defaults and bounds", () => {
    expect(ListProjectsQuery.parse({})).toMatchObject({ sort: "updated", scope: "all", limit: 24 });
    expect(ListProjectsQuery.parse({ limit: "5", sort: "name", q: "  " })).toMatchObject({
      limit: 5,
      sort: "name",
      q: undefined,
    });
    expect(ListProjectsQuery.safeParse({ limit: "1000" }).success).toBe(false);
    expect(ListProjectsQuery.safeParse({ sort: "owner" }).success).toBe(false);
    expect(ListProjectsQuery.safeParse({ scope: "everyone" }).success).toBe(false);
  });
});

describe("authorization matrix", () => {
  const owner = "a".repeat(24),
    editor = "b".repeat(24),
    viewer = "c".repeat(24),
    stranger = "d".repeat(24);
  const project = {
    ownerId: owner,
    collaborators: [
      { userId: editor, role: "editor" },
      { userId: viewer, role: "viewer" },
    ],
    permissions: { collaboratorsCanDuplicate: true },
  };
  it("derives roles", () => {
    expect(roleFor(project, owner)).toBe("owner");
    expect(roleFor(project, editor)).toBe("editor");
    expect(roleFor(project, viewer)).toBe("viewer");
    expect(roleFor(project, stranger)).toBeNull();
  });
  it.each([
    ["view", [true, true, true, false]],
    ["rename", [true, true, false, false]],
    ["edit", [true, true, false, false]],
    ["resize", [true, false, false, false]],
    ["changeBackground", [true, false, false, false]],
    ["delete", [true, false, false, false]],
    ["restore", [true, false, false, false]],
    ["duplicate", [true, true, true, false]],
    ["manageMembers", [true, false, false, false]],
  ] as const)("%s → owner/editor/viewer/stranger = %o", (action, expected) => {
    const got = [owner, editor, viewer, stranger].map((u) =>
      can(roleFor(project, u), action, project),
    );
    expect(got).toEqual(expected);
  });
  it("respects collaboratorsCanDuplicate=false (owner still can)", () => {
    const locked = { ...project, permissions: { collaboratorsCanDuplicate: false } };
    expect(can("editor", "duplicate", locked)).toBe(false);
    expect(can("owner", "duplicate", locked)).toBe(true);
  });
});
