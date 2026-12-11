import "server-only";
import { trusted, Types, type ClientSession } from "mongoose";
import { ApiError } from "@/lib/api/errors";
import { connectDB } from "@/lib/db/connect";
import { storage } from "@/lib/storage";
import { Project, PROJECT_NAME_COLLATION, type ProjectDoc } from "@/models/Project";
import { User } from "@/models/User";
import { can, roleFor, type ProjectAction } from "./authz";
import { MAX_PROJECTS_PER_USER, NAME_MAX, THUMBNAIL_MAX_BYTES } from "./constants";
import {
  CreateProjectInput,
  DuplicateProjectInput,
  ListProjectsQuery,
  RenameProjectInput,
  UpdateProjectInput,
  type ProjectDTO,
  type ProjectListDTO,
  type QuotaDTO,
} from "./schemas";

type LeanProject = ProjectDoc & { _id: Types.ObjectId; createdAt: Date; updatedAt: Date };
type LeanPerson = { _id: Types.ObjectId; name?: string | null; image?: string | null };

export const LIMIT_REACHED_CODE = "PROJECT_LIMIT_REACHED";

/* ------------------------------------------------------------------ helpers */

function oid(id: string, notFound = true): Types.ObjectId {
  if (!Types.ObjectId.isValid(id) || !/^[a-f0-9]{24}$/i.test(id)) {
    throw notFound ? ApiError.notFound("Project not found") : ApiError.badRequest("Invalid id");
  }
  return new Types.ObjectId(id);
}

function escapeRegex(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function limitReached() {
  return new ApiError(
    409,
    LIMIT_REACHED_CODE,
    `You've reached the limit of ${MAX_PROJECTS_PER_USER} canvases. Delete one to create another.`,
    { limit: MAX_PROJECTS_PER_USER },
  );
}

/**
 * Atomically reserves one project slot. The conditional update on the user's counter is the
 * concurrency guard: under parallel creates only requests that see `projectCount < limit`
 * win; inside a transaction the loser gets a write conflict and is retried.
 */
async function reserveSlot(userId: Types.ObjectId, session: ClientSession) {
  const res = await User.updateOne(
    { _id: userId, projectCount: trusted({ $lt: MAX_PROJECTS_PER_USER }) },
    { $inc: { projectCount: 1 } },
    { session },
  );
  if (res.matchedCount === 0) {
    const exists = await User.exists({ _id: userId }).session(session);
    if (!exists) throw ApiError.unauthorized();
    throw limitReached();
  }
}

async function releaseSlot(userId: Types.ObjectId, session: ClientSession) {
  await User.updateOne(
    { _id: userId, projectCount: trusted({ $gt: 0 }) },
    { $inc: { projectCount: -1 } },
    { session },
  );
}

async function withTxn<T>(fn: (session: ClientSession) => Promise<T>): Promise<T> {
  const m = await connectDB();
  let result: T;
  await m.connection.transaction(async (session) => {
    result = await fn(session);
  });
  return result!;
}

/** Loads a project the user can access, enforcing `action`. Non-members get 404. */
async function loadForAction(
  userId: string,
  projectId: string,
  action: ProjectAction,
  { allowDeleted = false } = {},
): Promise<{ project: LeanProject; role: NonNullable<ReturnType<typeof roleFor>> }> {
  await connectDB();
  const project = await Project.findById(oid(projectId)).lean<LeanProject>();
  const role = project ? roleFor(project, userId) : null;
  if (!project || !role) throw ApiError.notFound("Project not found");
  if (project.deletedAt && !allowDeleted) throw ApiError.notFound("Project not found");
  if (!can(role, action, project)) {
    // Viewers can see the project exists, so a 403 is not an information leak here.
    throw ApiError.forbidden("You don't have permission to do that");
  }
  return { project, role };
}

async function peopleById(ids: (Types.ObjectId | null | undefined)[]) {
  const unique = [...new Set(ids.filter(Boolean).map((i) => i!.toString()))];
  if (unique.length === 0) return new Map<string, LeanPerson>();
  const users = await User.find({ _id: trusted({ $in: unique.map((u) => new Types.ObjectId(u)) }) })
    .select({ name: 1, image: 1 })
    .lean<LeanPerson[]>();
  return new Map(users.map((u) => [u._id.toString(), u]));
}

function toDTO(p: LeanProject, userId: string, people: Map<string, LeanPerson>): ProjectDTO {
  const person = (id: Types.ObjectId | null | undefined) => {
    if (!id) return null;
    const u = people.get(id.toString());
    return { id: id.toString(), name: u?.name ?? null, image: u?.image ?? null };
  };
  return {
    id: p._id.toString(),
    name: p.name,
    description: p.description ?? "",
    canvasWidth: p.canvasWidth,
    canvasHeight: p.canvasHeight,
    backgroundColor: p.backgroundColor ?? "#ffffff",
    backgroundTransparent: Boolean(p.backgroundTransparent),
    thumbnailUrl: p.thumbnailFileId
      ? `/api/projects/${p._id}/thumbnail?v=${p.thumbnailFileId.toString()}`
      : null,
    role: roleFor(p, userId) ?? "viewer",
    owner: person(p.ownerId)!,
    lastEditedBy: person(p.lastEditedBy),
    collaboratorCount: p.collaborators?.length ?? 0,
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
    lastOpenedAt: p.lastOpenedAt ? p.lastOpenedAt.toISOString() : null,
    deletedAt: p.deletedAt ? p.deletedAt.toISOString() : null,
  };
}

async function toDTOs(projects: LeanProject[], userId: string) {
  const people = await peopleById(projects.flatMap((p) => [p.ownerId, p.lastEditedBy]));
  return projects.map((p) => toDTO(p, userId, people));
}

/* -------------------------------------------------------------- cursor codec */

type Cursor = { v: string | number; id: string };

export function encodeCursor(c: Cursor) {
  return Buffer.from(JSON.stringify(c)).toString("base64url");
}

export function decodeCursor(raw: string | undefined): Cursor | null {
  if (!raw) return null;
  try {
    const c = JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
    if (
      c &&
      (typeof c.v === "string" || typeof c.v === "number") &&
      typeof c.id === "string" &&
      /^[a-f0-9]{24}$/i.test(c.id)
    ) {
      return c;
    }
  } catch {
    /* fall through */
  }
  throw ApiError.badRequest("Invalid cursor");
}

const SORTS = {
  updated: { field: "updatedAt", dir: -1 },
  created: { field: "createdAt", dir: -1 },
  name: { field: "name", dir: 1 },
  opened: { field: "lastOpenedAt", dir: -1 },
} as const;

/* ---------------------------------------------------------------- operations */

export async function getQuota(userId: string): Promise<QuotaDTO> {
  await connectDB();
  const u = await User.findById(oid(userId, false)).select({ projectCount: 1 }).lean<{
    projectCount?: number;
  }>();
  return { used: u?.projectCount ?? 0, limit: MAX_PROJECTS_PER_USER };
}

export async function createProject(userId: string, raw: unknown): Promise<ProjectDTO> {
  const input = CreateProjectInput.parse(raw);
  const owner = oid(userId, false);
  const created = await withTxn(async (session) => {
    await reserveSlot(owner, session);
    const [doc] = await Project.create(
      [
        {
          ...input,
          ownerId: owner,
          lastEditedBy: owner,
          lastOpenedAt: new Date(),
        },
      ],
      { session },
    );
    return doc.toObject() as LeanProject;
  });
  return (await toDTOs([created], userId))[0];
}

export async function listProjects(userId: string, raw: unknown): Promise<ProjectListDTO> {
  const q = ListProjectsQuery.parse(raw);
  await connectDB();
  const me = oid(userId, false);
  const { field, dir } = SORTS[q.sort];

  const live = { deletedAt: null };
  const filter: Record<string, unknown> =
    q.scope === "owned"
      ? { ownerId: me, ...live }
      : q.scope === "shared"
        ? { "collaborators.userId": me, ...live }
        : q.scope === "trash"
          ? { ownerId: me, deletedAt: trusted({ $ne: null }) }
          : { $or: [{ ownerId: me }, { "collaborators.userId": me }], ...live };

  const and: Record<string, unknown>[] = [filter];
  if (q.q) and.push({ name: trusted({ $regex: escapeRegex(q.q), $options: "i" }) });

  const cursor = decodeCursor(q.cursor);
  if (cursor) {
    const v = field === "name" ? String(cursor.v) : new Date(Number(cursor.v));
    const cmp = dir === 1 ? "$gt" : "$lt";
    and.push({
      $or: [
        { [field]: trusted({ [cmp]: v }) },
        { [field]: v, _id: trusted({ [cmp]: new Types.ObjectId(cursor.id) }) },
      ],
    });
  }

  const query = Project.find(and.length === 1 ? and[0] : { $and: and })
    .sort({ [field]: dir, _id: dir })
    .limit(q.limit + 1);
  if (field === "name") query.collation(PROJECT_NAME_COLLATION);
  const rows = await query.lean<LeanProject[]>();

  const page = rows.slice(0, q.limit);
  const last = page.at(-1);
  const nextCursor =
    rows.length > q.limit && last
      ? encodeCursor({
          v: field === "name" ? last.name : ((last[field] as Date | null)?.getTime() ?? 0),
          id: last._id.toString(),
        })
      : null;

  const [items, quota] = await Promise.all([toDTOs(page, userId), getQuota(userId)]);
  return { items, nextCursor, quota };
}

export async function getProject(userId: string, projectId: string): Promise<ProjectDTO> {
  const { project } = await loadForAction(userId, projectId, "view");
  return (await toDTOs([project], userId))[0];
}

export async function updateProject(
  userId: string,
  projectId: string,
  raw: unknown,
): Promise<ProjectDTO> {
  const input = UpdateProjectInput.parse(raw);
  const resizing = input.canvasWidth !== undefined;
  const onlyName = Object.keys(input).every((k) => k === "name");
  const action: ProjectAction = resizing ? "resize" : onlyName ? "rename" : "edit";
  const { project } = await loadForAction(userId, projectId, action);

  const updated = await Project.findOneAndUpdate(
    { _id: project._id, deletedAt: null },
    { $set: { ...input, lastEditedBy: oid(userId, false) } },
    { returnDocument: "after", runValidators: true },
  ).lean<LeanProject>();
  if (!updated) throw ApiError.notFound("Project not found");
  return (await toDTOs([updated], userId))[0];
}

export async function renameProject(userId: string, projectId: string, raw: unknown) {
  const { name } = RenameProjectInput.parse(raw);
  return updateProject(userId, projectId, { name });
}

/** Copies a project into the caller's lobby (counts toward their limit). */
export async function duplicateProject(
  userId: string,
  projectId: string,
  raw: unknown,
): Promise<ProjectDTO> {
  const input = DuplicateProjectInput.parse(raw);
  const { project: src } = await loadForAction(userId, projectId, "duplicate");
  const me = oid(userId, false);
  const suffix = " (copy)";
  const name = input.name ?? `${src.name.slice(0, NAME_MAX - suffix.length)}${suffix}`;

  const copy = await withTxn(async (session) => {
    await reserveSlot(me, session);
    const [doc] = await Project.create(
      [
        {
          ownerId: me,
          name,
          description: src.description,
          canvasWidth: src.canvasWidth,
          canvasHeight: src.canvasHeight,
          backgroundColor: src.backgroundColor,
          backgroundTransparent: src.backgroundTransparent,
          // Collaborators and sharing settings are not copied: the copy is private.
          lastEditedBy: me,
          lastOpenedAt: new Date(),
        },
      ],
      { session },
    );
    return doc.toObject() as LeanProject;
  });

  // Copy the thumbnail into a new immutable file (best effort; never shares file ids).
  if (src.thumbnailFileId) {
    try {
      const fileId = await copyThumbnail(src, userId, copy._id.toString());
      if (fileId) {
        await Project.updateOne(
          { _id: copy._id },
          { $set: { thumbnailFileId: new Types.ObjectId(fileId) } },
          { timestamps: false },
        );
        copy.thumbnailFileId = new Types.ObjectId(fileId);
      }
    } catch (err) {
      console.error(
        JSON.stringify({ level: "warn", msg: "thumbnail copy failed", err: String(err) }),
      );
    }
  }
  return (await toDTOs([copy], userId))[0];
}

async function copyThumbnail(src: LeanProject, userId: string, newProjectId: string) {
  const id = src.thumbnailFileId!.toString();
  const [stat, stream] = await Promise.all([
    storage.stat("thumbnails", id),
    storage.open("thumbnails", id),
  ]);
  if (!stat || !stream) return null;
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  const file = await storage.put("thumbnails", bytes, {
    projectId: newProjectId,
    createdBy: userId,
    contentType: stat.metadata.contentType,
  });
  return file.id;
}

/** Soft delete: moves the project to "Recently deleted" and frees a slot. Owner only. */
export async function deleteProject(userId: string, projectId: string): Promise<void> {
  const { project } = await loadForAction(userId, projectId, "delete");
  await withTxn(async (session) => {
    const res = await Project.updateOne(
      { _id: project._id, ownerId: project.ownerId, deletedAt: null },
      { $set: { deletedAt: new Date() } },
      { session, timestamps: false },
    );
    // Only release the slot if this request performed the delete (idempotent under races).
    if (res.modifiedCount === 1) await releaseSlot(project.ownerId as Types.ObjectId, session);
  });
}

/** Restores a soft-deleted project (needs a free slot). Owner only. */
export async function restoreProject(userId: string, projectId: string): Promise<ProjectDTO> {
  const { project } = await loadForAction(userId, projectId, "restore", { allowDeleted: true });
  if (!project.deletedAt) return (await toDTOs([project], userId))[0];
  const restored = await withTxn(async (session) => {
    await reserveSlot(project.ownerId as Types.ObjectId, session);
    const doc = await Project.findOneAndUpdate(
      { _id: project._id, deletedAt: trusted({ $ne: null }) },
      { $set: { deletedAt: null } },
      { session, returnDocument: "after", timestamps: false },
    ).lean<LeanProject>();
    if (!doc) throw ApiError.conflict("Project was already restored");
    return doc;
  });
  return (await toDTOs([restored], userId))[0];
}

/** Permanently deletes a project that is already in "Recently deleted". Owner only. */
export async function purgeProject(userId: string, projectId: string): Promise<void> {
  const { project } = await loadForAction(userId, projectId, "delete", { allowDeleted: true });
  if (!project.deletedAt) {
    throw ApiError.conflict("Move the project to Recently deleted before deleting it permanently");
  }
  const res = await Project.deleteOne({ _id: project._id, deletedAt: trusted({ $ne: null }) });
  if (res.deletedCount === 1 && project.thumbnailFileId) {
    await storage.delete("thumbnails", project.thumbnailFileId.toString());
  }
}

/** Records that the project was opened. Does not change "last modified". */
export async function markOpened(userId: string, projectId: string): Promise<void> {
  const { project } = await loadForAction(userId, projectId, "view");
  await Project.updateOne(
    { _id: project._id },
    { $set: { lastOpenedAt: new Date() } },
    { timestamps: false },
  );
}

/* ---------------------------------------------------------------- thumbnails */

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Content type from magic bytes. Only PNG and WebP are accepted. */
export function sniffImageType(bytes: Uint8Array): "image/png" | "image/webp" | null {
  if (PNG_MAGIC.every((b, i) => bytes[i] === b)) return "image/png";
  const ascii = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));
  if (bytes.length > 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  return null;
}

export async function setThumbnail(
  userId: string,
  projectId: string,
  bytes: Uint8Array,
): Promise<ProjectDTO> {
  if (bytes.byteLength === 0) throw ApiError.badRequest("Empty image");
  if (bytes.byteLength > THUMBNAIL_MAX_BYTES) {
    throw new ApiError(413, "PAYLOAD_TOO_LARGE", "Thumbnail is too large");
  }
  const contentType = sniffImageType(bytes);
  if (!contentType) throw ApiError.badRequest("Thumbnail must be a PNG or WebP image");

  const { project } = await loadForAction(userId, projectId, "edit");
  const file = await storage.put("thumbnails", bytes, {
    projectId: project._id.toString(),
    createdBy: userId,
    contentType,
  });
  const updated = await Project.findOneAndUpdate(
    { _id: project._id },
    { $set: { thumbnailFileId: new Types.ObjectId(file.id) } },
    { returnDocument: "after", timestamps: false },
  ).lean<LeanProject>();
  if (project.thumbnailFileId) {
    await storage.delete("thumbnails", project.thumbnailFileId.toString()).catch(() => {});
  }
  return (await toDTOs([updated!], userId))[0];
}

export async function openThumbnail(userId: string, projectId: string) {
  const { project } = await loadForAction(userId, projectId, "view", { allowDeleted: true });
  if (!project.thumbnailFileId) throw ApiError.notFound("No thumbnail");
  const id = project.thumbnailFileId.toString();
  const stat = await storage.stat("thumbnails", id);
  // Defence in depth: the file must belong to this project.
  if (!stat || stat.metadata.projectId !== project._id.toString()) {
    throw ApiError.notFound("No thumbnail");
  }
  const stream = await storage.open("thumbnails", id);
  if (!stream) throw ApiError.notFound("No thumbnail");
  return { stream, stat };
}
