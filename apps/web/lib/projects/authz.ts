import type { ProjectRole } from "./schemas";

/** Actions on a project (docs/SECURITY_PLAN.md §7.2). */
export type ProjectAction =
  | "view"
  | "edit" // draw, change layers, description
  | "rename"
  | "resize"
  | "changeBackground"
  | "delete"
  | "restore"
  | "duplicate"
  | "manageMembers";

const MATRIX: Record<ProjectAction, readonly ProjectRole[]> = {
  view: ["owner", "editor", "viewer"],
  edit: ["owner", "editor"],
  rename: ["owner", "editor"],
  resize: ["owner"],
  changeBackground: ["owner"], // F17
  delete: ["owner"],
  restore: ["owner"],
  duplicate: ["owner", "editor", "viewer"],
  manageMembers: ["owner"],
};

type ProjectLike = {
  ownerId: { toString(): string };
  collaborators?: { userId: { toString(): string }; role: string }[] | null;
  permissions?: { collaboratorsCanDuplicate?: boolean | null } | null;
};

/** The user's role on a project, or null when they have no access. */
export function roleFor(project: ProjectLike, userId: string): ProjectRole | null {
  if (project.ownerId.toString() === userId) return "owner";
  const c = project.collaborators?.find((x) => x.userId.toString() === userId);
  return c?.role === "editor" || c?.role === "viewer" ? c.role : null;
}

export function can(role: ProjectRole | null, action: ProjectAction, project?: ProjectLike) {
  if (!role) return false;
  if (!MATRIX[action].includes(role)) return false;
  if (action === "duplicate" && role !== "owner" && project) {
    return project.permissions?.collaboratorsCanDuplicate !== false;
  }
  return true;
}
