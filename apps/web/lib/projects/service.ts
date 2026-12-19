import "server-only";
import { trusted, Types, type ClientSession, type PipelineStage } from "mongoose";
import { ApiError } from "@/lib/api/errors";
import { connectDB } from "@/lib/db/connect";
import { storage } from "@/lib/storage";
import { Project, PROJECT_NAME_COLLATION, type ProjectDoc } from "@/models/Project";
import { ProjectOpen } from "@/models/ProjectOpen";
import { User } from "@/models/User";
import { Room } from "@/models/Room";
import { RoomLive } from "@/models/RoomLive";
import { Job } from "@/models/Job";
import { PARTICIPANT_COLORS } from "@/lib/rooms/constants";
import { can, roleFor, type ProjectAction } from "./authz";
import { entitlementsFor, type BillingSnapshot } from "@/lib/billing/entitlements";
import { entitlementClock } from "@/lib/billing/clock";
import { proAt, gateOwner } from "@/lib/billing/gate";
import { FREE_LIMITS, PRO_LIMITS } from "@/lib/billing/plans";
import { NAME_MAX, THUMBNAIL_MAX_BYTES, TRASH_KEEP_DAYS } from "./constants";
import { canvasLimitHint, restoreBlockedMessage } from "./quota-copy";
import {
  assertCopyAllowed,
  canvasCleanupStatus,
  deleteCanvasState,
  type CanvasCopy,
} from "@/lib/sync/canvas-store";
import { errorSummary } from "@/lib/log/error-summary";
import { decodeCursor, encodeCursor } from "./cursor";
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
type LeanPerson = {
  _id: Types.ObjectId;
  name?: string | null;
  image?: string | null;
  username?: string | null;
};
type OpenedMap = Map<string, Date>;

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

/** No free canvas slot. `details` carries the real numbers for the pages to explain. */
function limitReached(limit: number, used: number) {
  return new ApiError(
    409,
    LIMIT_REACHED_CODE,
    canvasLimitHint(used, limit) ?? `You've reached the limit of ${limit} canvases.`,
    { limit, used },
  );
}

/**
 * Atomically reserves one project slot. The conditional update on the user's counter is the
 * concurrency guard: under parallel creates only requests that see `projectCount < limit`
 * win; inside a transaction the loser gets a write conflict and is retried.
 *
 * The limit depends on the owner's plan, decided in the same single-document update: under
 * the Free limit always, or under the Pro limit while they have Pro (`proAt`). Plan changes
 * write this same document (lib/billing/gate.ts), so the two never commit past each other.
 * A downgrade never removes canvases; it only stops new ones above the Free limit.
 *
 * `now` is the decision moment (decision-time policy, lib/billing/gate.ts): read inside each
 * transaction attempt, just before the update that decides.
 */
async function reserveSlot(userId: Types.ObjectId, session: ClientSession) {
  const now = entitlementClock.now();
  const res = await User.updateOne(
    {
      _id: userId,
      $or: [
        { projectCount: trusted({ $lt: FREE_LIMITS.projects }) },
        { projectCount: trusted({ $lt: PRO_LIMITS.projects }), ...proAt(now) },
      ],
    },
    { $inc: { projectCount: 1 } },
    { session },
  );
  if (res.matchedCount === 0) {
    const u = await User.findById(userId)
      .select({ billing: 1, projectCount: 1 })
      .session(session)
      .lean<{ billing?: BillingSnapshot; projectCount?: number }>();
    if (!u) throw ApiError.unauthorized();
    throw limitReached(entitlementsFor(u.billing, now).limits.projects, u.projectCount ?? 0);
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
  action: ProjectAction | readonly ProjectAction[],
  { allowDeleted = false } = {},
): Promise<{ project: LeanProject; role: NonNullable<ReturnType<typeof roleFor>> }> {
  const actions: readonly ProjectAction[] = typeof action === "string" ? [action] : action;
  await connectDB();
  const project = await Project.findById(oid(projectId)).lean<LeanProject>();
  const role = project ? roleFor(project, userId) : null;
  if (!project || !role) throw ApiError.notFound("Project not found");
  if (project.deletedAt && !allowDeleted) throw ApiError.notFound("Project not found");
  if (!actions.every((a) => can(role, a, project))) {
    // Viewers can see the project exists, so a 403 is not an information leak here.
    throw ApiError.forbidden("You don't have permission to do that");
  }
  return { project, role };
}

async function peopleById(ids: (Types.ObjectId | null | undefined)[]) {
  const unique = [...new Set(ids.filter(Boolean).map((i) => i!.toString()))];
  if (unique.length === 0) return new Map<string, LeanPerson>();
  const users = await User.find({ _id: trusted({ $in: unique.map((u) => new Types.ObjectId(u)) }) })
    .select({ name: 1, image: 1, username: 1 })
    .lean<LeanPerson[]>();
  return new Map(users.map((u) => [u._id.toString(), u]));
}

function toDTO(
  p: LeanProject,
  userId: string,
  people: Map<string, LeanPerson>,
  opened: OpenedMap,
): ProjectDTO {
  const person = (id: Types.ObjectId | null | undefined) => {
    if (!id) return null;
    const u = people.get(id.toString());
    return {
      id: id.toString(),
      name: u?.name ?? null,
      image: u?.image ?? null,
      username: u?.username ?? null,
    };
  };
  return {
    id: p._id.toString(),
    canvasEpoch: p.canvasEpoch ?? 0,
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
    // When *this user* last opened it (per-user activity, never another user's).
    lastOpenedAt: opened.get(p._id.toString())?.toISOString() ?? null,
    deletedAt: p.deletedAt ? p.deletedAt.toISOString() : null,
    drawingStartedAt: p.drawingStartedAt ? p.drawingStartedAt.toISOString() : null,
    roomId: p.roomId ? p.roomId.toString() : null,
    roomMode: p.roomMode ?? null,
    group: null,
  };
}

/** This user's last-open times for the given projects (one indexed query). */
async function openedByUser(userId: string, projectIds: Types.ObjectId[]): Promise<OpenedMap> {
  if (projectIds.length === 0) return new Map();
  const rows = await ProjectOpen.find({
    userId: new Types.ObjectId(userId),
    projectId: trusted({ $in: projectIds }),
  })
    .select({ projectId: 1, openedAt: 1, _id: 0 })
    .lean<{ projectId: Types.ObjectId; openedAt: Date }[]>();
  return new Map(rows.map((r) => [r.projectId.toString(), r.openedAt]));
}

async function toDTOs(projects: LeanProject[], userId: string, opened?: OpenedMap) {
  const [people, openedMap, groups] = await Promise.all([
    peopleById(projects.flatMap((p) => [p.ownerId, p.lastEditedBy])),
    opened ??
      openedByUser(
        userId,
        projects.map((p) => p._id),
      ),
    sideBySideGroups(projects, userId),
  ]);
  return projects.map((p) => ({
    ...toDTO(p, userId, people, openedMap),
    group: groups.get(p._id.toString()) ?? null,
  }));
}

type GroupMember = NonNullable<ProjectDTO["group"]>[number];

/**
 * For each of your own canvases from a side-by-side room: everyone's drawing from that room
 * that you can see (yours first, then by when they were made). Found through the canvases
 * shared with you (the collaborator index), so it works after the room has expired; the
 * room, while it exists, gives each person their colour.
 */
async function sideBySideGroups(
  projects: LeanProject[],
  userId: string,
): Promise<Map<string, GroupMember[]>> {
  const out = new Map<string, GroupMember[]>();
  const me = new Types.ObjectId(userId);
  const own = projects.filter((p) => p.roomId && p.ownerId.equals(me) && !p.deletedAt);
  if (own.length === 0) return out;
  const roomIds = [...new Set(own.map((p) => p.roomId!.toString()))].map(
    (id) => new Types.ObjectId(id),
  );
  const rooms = await Room.find({ _id: trusted({ $in: roomIds }) })
    .select({ mode: 1, participants: 1 })
    .lean<
      {
        _id: Types.ObjectId;
        mode: string;
        participants: { userId: Types.ObjectId; color: string; name: string }[];
      }[]
    >();
  const roomById = new Map(rooms.map((r) => [r._id.toString(), r]));
  const sbs = own.filter(
    (p) => (p.roomMode ?? roomById.get(p.roomId!.toString())?.mode ?? null) === "side-by-side",
  );
  if (sbs.length === 0) return out;
  const others = await Project.find({
    "collaborators.userId": me,
    deletedAt: null,
    roomId: trusted({
      $in: [...new Set(sbs.map((p) => p.roomId!.toString()))].map((id) => new Types.ObjectId(id)),
    }),
  })
    .sort({ _id: 1 }) // made in the room's order
    .lean<LeanProject[]>();
  // Named as in the room: their username (what friends saw while drawing).
  const ownerIds = [...new Set([...sbs, ...others].map((p) => p.ownerId.toString()))];
  const users = await User.find({
    _id: trusted({ $in: ownerIds.map((u) => new Types.ObjectId(u)) }),
  })
    .select({ name: 1, image: 1, username: 1 })
    .lean<(LeanPerson & { username?: string | null })[]>();
  const people = new Map(users.map((u) => [u._id.toString(), u]));
  for (const p of sbs) {
    const room = roomById.get(p.roomId!.toString());
    const members = [
      p,
      ...others.filter((o) => o.roomId?.equals(p.roomId!) && !o.ownerId.equals(me)),
    ];
    out.set(
      p._id.toString(),
      members.map((m, i) => {
        const owner = people.get(m.ownerId.toString());
        return {
          id: m._id.toString(),
          userId: m.ownerId.toString(),
          name:
            room?.participants.find((x) => x.userId.equals(m.ownerId))?.name ??
            owner?.username ??
            owner?.name ??
            "Someone",
          image: owner?.image ?? null,
          color:
            room?.participants.find((x) => x.userId.equals(m.ownerId))?.color ??
            PARTICIPANT_COLORS[i % PARTICIPANT_COLORS.length],
          thumbnailUrl: m.thumbnailFileId
            ? `/api/projects/${m._id}/thumbnail?v=${m.thumbnailFileId.toString()}`
            : null,
          mine: m.ownerId.equals(me),
        };
      }),
    );
  }
  return out;
}

/** Records that `userId` opened `projectId` now. Idempotent; safe under concurrent calls. */
async function recordOpen(
  userId: Types.ObjectId,
  projectId: Types.ObjectId,
  session?: ClientSession,
): Promise<Date> {
  if (!session) return withTxn((s) => recordOpen(userId, projectId, s));
  // A request authorized before purge must not upsert orphan activity afterwards.
  const parent = await Project.updateOne(
    { _id: projectId, deletedAt: null },
    { $inc: { canvasWriteRevision: 1 } },
    { session, timestamps: false },
  );
  if (!parent.matchedCount) throw ApiError.notFound("Project not found");
  const openedAt = new Date();
  const run = () =>
    ProjectOpen.updateOne(
      { userId, projectId },
      { $set: { openedAt } },
      { upsert: true, ...(session ? { session } : {}) },
    );
  await run();
  return openedAt;
}

const SORTS = {
  updated: { field: "updatedAt", dir: -1 },
  created: { field: "createdAt", dir: -1 },
  name: { field: "name", dir: 1 },
} as const;

/** Runs `fn` in a MongoDB transaction (rooms create their canvases in one). */
export const inTransaction = withTxn;

export type RoomCanvasSpec = {
  /** The room's mode, kept on the canvas (see Project `roomMode`). */
  roomMode?: string;
  ownerId: Types.ObjectId;
  ownerName: string;
  name: string;
  roomId: Types.ObjectId;
  canvasWidth: number;
  canvasHeight: number;
  backgroundColor: string;
  collaborators: { userId: Types.ObjectId; role: "editor" | "viewer" }[];
  addedBy: Types.ObjectId;
};

/**
 * Creates a room's canvases inside the caller's transaction. Each canvas uses one of its
 * owner's slots; a full owner fails the whole start with a message naming them.
 */
export async function createRoomCanvases(
  specs: RoomCanvasSpec[],
  session: ClientSession,
): Promise<Types.ObjectId[]> {
  const ids: Types.ObjectId[] = [];
  for (const spec of specs) {
    await assertSharingAllowed(spec.ownerId, spec.collaborators.length, session);
    try {
      await reserveSlot(spec.ownerId, session);
    } catch (err) {
      if (err instanceof ApiError && err.code === LIMIT_REACHED_CODE) {
        const limit = (err.details as { limit?: number } | undefined)?.limit;
        throw new ApiError(
          409,
          LIMIT_REACHED_CODE,
          `${spec.ownerName || "Someone"} has no free canvas slots (${limit} max). They can delete a canvas, then start again.`,
          { limit },
        );
      }
      throw err;
    }
    const now = new Date();
    const [doc] = await Project.create(
      [
        {
          ownerId: spec.ownerId,
          name: spec.name.slice(0, NAME_MAX),
          canvasWidth: spec.canvasWidth,
          canvasHeight: spec.canvasHeight,
          backgroundColor: spec.backgroundColor,
          collaborators: spec.collaborators.map((c) => ({
            userId: c.userId,
            role: c.role,
            addedBy: spec.addedBy,
            addedAt: now,
          })),
          lastEditedBy: spec.ownerId,
          roomId: spec.roomId,
          roomMode: spec.roomMode ?? null,
          // The server writes the canvas's first state, so artwork exists from the start.
          drawingStartedAt: now,
        },
      ],
      { session },
    );
    ids.push(doc._id);
  }
  return ids;
}

/** Room canvases whose collaborators change role together (relay end: editors → viewers). */
export async function setRoomCollaboratorRole(
  projectIds: Types.ObjectId[],
  role: "editor" | "viewer",
  session?: ClientSession,
): Promise<void> {
  if (projectIds.length === 0) return;
  await Project.updateMany(
    { _id: trusted({ $in: projectIds }) },
    { $set: { "collaborators.$[].role": role } },
    { timestamps: false, session },
  );
}

/** Every sharing addition conflicts with billing changes on the owner's document. */
export async function assertSharingAllowed(
  ownerId: Types.ObjectId,
  count: number,
  session: ClientSession,
) {
  const decision = await gateOwner(ownerId, session);
  if (!decision) throw ApiError.notFound("Canvas owner not found");
  const limit = decision.limits.collaborators;
  if (count > limit)
    throw new ApiError(
      409,
      "SHARING_LIMIT",
      `This canvas owner's plan allows sharing with ${limit} people. Existing access is preserved.`,
      { limit },
    );
}

/** Idempotent for existing members, including grandfathered sharing after a downgrade. */
export async function addRoomCollaborator(
  projectId: Types.ObjectId,
  userId: Types.ObjectId,
  role: "editor" | "viewer",
  addedBy: Types.ObjectId,
  session?: ClientSession,
): Promise<void> {
  if (!session) return withTxn((s) => addRoomCollaborator(projectId, userId, role, addedBy, s));
  const project = await Project.findById(projectId).session(session).lean<LeanProject>();
  if (
    !project ||
    project.ownerId.equals(userId) ||
    project.collaborators.some((c) => c.userId.equals(userId))
  )
    return;
  await assertSharingAllowed(project.ownerId, project.collaborators.length + 1, session);
  await Project.updateOne(
    {
      _id: projectId,
      "collaborators.userId": trusted({ $ne: userId }),
      ownerId: trusted({ $ne: userId }),
    },
    { $push: { collaborators: { userId, role, addedBy, addedAt: new Date() } } },
    { timestamps: false, session },
  );
}

/** A project's access facts for the sync endpoints (no DTO work). Non-members get 404. */
export async function loadProjectAccess(userId: string, projectId: string, action: ProjectAction) {
  const { project, role } = await loadForAction(userId, projectId, action);
  return { project, role };
}

/* ---------------------------------------------------------------- operations */

export async function getQuota(userId: string): Promise<QuotaDTO> {
  await connectDB();
  const u = await User.findById(oid(userId, false))
    .select({ projectCount: 1, billing: 1 })
    .lean<{ projectCount?: number; billing?: BillingSnapshot }>();
  return {
    used: u?.projectCount ?? 0,
    limit: entitlementsFor(u?.billing, entitlementClock.now()).limits.projects,
  };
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
        },
      ],
      { session },
    );
    // A new canvas opens straight away, so it starts in the creator's "Recently opened".
    const openedAt = await recordOpen(owner, doc._id, session);
    return { project: doc.toObject() as LeanProject, openedAt };
  });
  return (
    await toDTOs(
      [created.project],
      userId,
      new Map([[created.project._id.toString(), created.openedAt]]),
    )
  )[0];
}

export async function listProjects(userId: string, raw: unknown): Promise<ProjectListDTO> {
  const q = ListProjectsQuery.parse(raw);
  await connectDB();
  const me = oid(userId, false);
  const cursor = decodeCursor(q.cursor, q.sort, userId);

  const live = { deletedAt: null };
  const filter: Record<string, unknown> =
    q.scope === "owned"
      ? { ownerId: me, ...live }
      : q.scope === "shared"
        ? { "collaborators.userId": me, ...live }
        : q.scope === "trash"
          ? { ownerId: me, deletedAt: trusted({ $ne: null }) }
          : {
              // All canvases: yours, and ones shared with you to draw on. Room canvases you
              // could only watch (a friend's battle or side-by-side drawing, a relay that went
              // back to its starter) stay under "Shared with me" and in the room.
              $or: [
                { ownerId: me },
                { roomId: null, "collaborators.userId": me },
                { collaborators: trusted({ $elemMatch: { userId: me, role: "editor" } }) },
              ],
              ...live,
            };

  const and: Record<string, unknown>[] = [filter];
  if (q.q) and.push({ name: trusted({ $regex: escapeRegex(q.q), $options: "i" }) });

  const [{ items, nextCursor }, quota] = await Promise.all([
    q.sort === "opened"
      ? listRecentlyOpened(me, userId, and, q.limit, cursor)
      : q.scope === "shared"
        ? listSharedByRoom(me, userId, and, q.sort, q.limit, cursor)
        : listByProjectField(userId, and, q.sort, q.limit, cursor),
    getQuota(userId),
  ]);
  return { items, nextCursor, quota };
}

type Cursor = ReturnType<typeof decodeCursor>;

/**
 * "Shared with me", one card per room: a room shares everyone's drawing with everyone, so
 * listing them one by one buries the canvases people shared on purpose under copies of the
 * same room. Each room is shown by its drawing that sorts first (the one most recently
 * changed, by default), carrying the others as its `group`; canvases shared outside a room
 * are listed as they are. Pages are cut after grouping, so a room is never split across them.
 */
async function listSharedByRoom(
  me: Types.ObjectId,
  userId: string,
  and: Record<string, unknown>[],
  sort: "updated" | "created" | "name",
  limit: number,
  cursor: Cursor,
) {
  const { field, dir } = SORTS[sort];
  const order = { [field]: dir, _id: dir } as Record<string, 1 | -1>;
  const after: PipelineStage[] = [];
  if (cursor) {
    const v = field === "name" ? String(cursor.v) : new Date(Number(cursor.v));
    const cmp = dir === 1 ? "$gt" : "$lt";
    after.push({
      $match: {
        $or: [
          { [field]: { [cmp]: v } },
          { [field]: v, _id: { [cmp]: new Types.ObjectId(cursor.id) } },
        ],
      },
    });
  }
  const rows = await Project.aggregate<LeanProject>(
    [
      { $match: (and.length === 1 ? and[0] : { $and: and }) as PipelineStage.Match["$match"] },
      { $sort: order },
      { $group: { _id: { $ifNull: ["$roomId", "$_id"] }, doc: { $first: "$$ROOT" } } },
      { $replaceRoot: { newRoot: "$doc" } },
      { $sort: order },
      ...after,
      { $limit: limit + 1 },
    ],
    field === "name" ? { collation: PROJECT_NAME_COLLATION } : {},
  );
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  const nextCursor =
    rows.length > limit && last
      ? encodeCursor(
          {
            s: sort,
            v: field === "name" ? last.name : (last[field] as Date).getTime(),
            id: last._id.toString(),
          },
          userId,
        )
      : null;
  const items = await toDTOs(page, userId);
  const groups = await sharedRoomGroups(page, me);
  return {
    items: items.map((p) => ({ ...p, group: groups.get(p.id) ?? p.group })),
    nextCursor,
  };
}

/** For each room canvas in `page`: every drawing from its room shared with `me` (if > 1). */
async function sharedRoomGroups(page: LeanProject[], me: Types.ObjectId) {
  const out = new Map<string, GroupMember[]>();
  const roomIds = [...new Set(page.filter((p) => p.roomId).map((p) => p.roomId!.toString()))];
  if (roomIds.length === 0) return out;
  const oids = roomIds.map((id) => new Types.ObjectId(id));
  const [all, rooms] = await Promise.all([
    Project.find({
      roomId: trusted({ $in: oids }),
      "collaborators.userId": me,
      deletedAt: null,
    })
      .sort({ _id: 1 }) // made in the room's order
      .select({ roomId: 1, ownerId: 1, thumbnailFileId: 1 })
      .lean<Pick<LeanProject, "_id" | "roomId" | "ownerId" | "thumbnailFileId">[]>(),
    Room.find({ _id: trusted({ $in: oids }) })
      .select({ participants: 1 })
      .lean<
        {
          _id: Types.ObjectId;
          participants: { userId: Types.ObjectId; color: string; name: string }[];
        }[]
      >(),
  ]);
  const people = await peopleById(all.map((p) => p.ownerId));
  const roomById = new Map(rooms.map((r) => [r._id.toString(), r]));
  for (const p of page) {
    if (!p.roomId) continue;
    const room = roomById.get(p.roomId.toString());
    const members = all.filter((m) => m.roomId?.equals(p.roomId!));
    if (members.length < 2) continue;
    out.set(
      p._id.toString(),
      members.map((m, i) => {
        const owner = people.get(m.ownerId.toString());
        const seat = room?.participants.find((x) => x.userId.equals(m.ownerId));
        return {
          id: m._id.toString(),
          userId: m.ownerId.toString(),
          name: seat?.name ?? owner?.username ?? owner?.name ?? "Someone",
          image: owner?.image ?? null,
          color: seat?.color ?? PARTICIPANT_COLORS[i % PARTICIPANT_COLORS.length],
          thumbnailUrl: m.thumbnailFileId
            ? `/api/projects/${m._id}/thumbnail?v=${m.thumbnailFileId.toString()}`
            : null,
          mine: false,
        };
      }),
    );
  }
  return out;
}

async function listByProjectField(
  userId: string,
  and: Record<string, unknown>[],
  sort: "updated" | "created" | "name",
  limit: number,
  cursor: Cursor,
) {
  const { field, dir } = SORTS[sort];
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
    .limit(limit + 1);
  if (field === "name") query.collation(PROJECT_NAME_COLLATION);
  const rows = await query.lean<LeanProject[]>();

  const page = rows.slice(0, limit);
  const last = page.at(-1);
  const nextCursor =
    rows.length > limit && last
      ? encodeCursor(
          {
            s: sort,
            v: field === "name" ? last.name : (last[field] as Date).getTime(),
            id: last._id.toString(),
          },
          userId,
        )
      : null;
  return { items: await toDTOs(page, userId), nextCursor };
}

/**
 * "Recently opened" for this user: walks their own activity records newest first and joins
 * them to projects with the normal access filter. Records for projects that are trashed,
 * no longer shared, or gone are skipped, so pages are filled from further records.
 */
async function listRecentlyOpened(
  me: Types.ObjectId,
  userId: string,
  and: Record<string, unknown>[],
  limit: number,
  cursor: Cursor,
) {
  type OpenRow = { projectId: Types.ObjectId; openedAt: Date };
  const found: { project: LeanProject; openedAt: Date }[] = [];
  let after = cursor ? { at: new Date(Number(cursor.v)), id: new Types.ObjectId(cursor.id) } : null;
  const batch = Math.min(limit * 2 + 1, 200);

  // Bounded: each pass consumes `batch` activity records; a user has at most a few hundred.
  for (let pass = 0; pass < 20 && found.length <= limit; pass++) {
    const where: Record<string, unknown> = { userId: me };
    if (after) {
      where.$or = [
        { openedAt: trusted({ $lt: after.at }) },
        { openedAt: after.at, projectId: trusted({ $lt: after.id }) },
      ];
    }
    const opens = await ProjectOpen.find(where)
      .sort({ openedAt: -1, projectId: -1 })
      .limit(batch)
      .select({ projectId: 1, openedAt: 1, _id: 0 })
      .lean<OpenRow[]>();
    if (opens.length === 0) break;

    const projects = await Project.find({
      $and: [...and, { _id: trusted({ $in: opens.map((o) => o.projectId) }) }],
    }).lean<LeanProject[]>();
    const byId = new Map(projects.map((p) => [p._id.toString(), p]));
    for (const o of opens) {
      const project = byId.get(o.projectId.toString());
      if (project) found.push({ project, openedAt: o.openedAt });
      if (found.length > limit) break;
    }
    const last = opens.at(-1)!;
    after = { at: last.openedAt, id: last.projectId };
    if (opens.length < batch) break;
  }

  const page = found.slice(0, limit);
  const last = page.at(-1);
  const nextCursor =
    found.length > limit && last
      ? encodeCursor(
          { s: "opened", v: last.openedAt.getTime(), id: last.project._id.toString() },
          userId,
        )
      : null;
  const opened: OpenedMap = new Map(page.map((r) => [r.project._id.toString(), r.openedAt]));
  return {
    items: await toDTOs(
      page.map((r) => r.project),
      userId,
      opened,
    ),
    nextCursor,
  };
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
  // Every field present must be allowed, so a mixed request can't borrow a weaker field's
  // permission (F17: background is owner-only, like resize).
  const { project } = await loadForAction(userId, projectId, updateActions(input));
  const touchesCanvas = CANVAS_FIELDS.some((k) => input[k] !== undefined);
  if (touchesCanvas && project.drawingStartedAt) throw canvasLocked();

  const updated = await Project.findOneAndUpdate(
    // Atomic with markDrawingStarted: a size/background change only applies if drawing still
    // hasn't started at write time, so a concurrent first save can't slip in between.
    touchesCanvas
      ? { _id: project._id, deletedAt: null, drawingStartedAt: null }
      : { _id: project._id, deletedAt: null },
    { $set: { ...input, lastEditedBy: oid(userId, false) } },
    { returnDocument: "after", runValidators: true },
  ).lean<LeanProject>();
  if (!updated) {
    if (touchesCanvas) {
      const now = await Project.findOne({ _id: project._id, deletedAt: null })
        .select({ drawingStartedAt: 1 })
        .lean<{ drawingStartedAt?: Date | null }>();
      if (now?.drawingStartedAt) throw canvasLocked();
    }
    throw ApiError.notFound("Project not found");
  }
  return (await toDTOs([updated], userId))[0];
}

/** The actions an update needs: one per kind of field present (docs/SECURITY_PLAN.md §7.2). */
function updateActions(input: Record<string, unknown>): ProjectAction[] {
  const has = (...keys: string[]) => keys.some((k) => input[k] !== undefined);
  const actions = new Set<ProjectAction>();
  if (has("name")) actions.add("rename");
  if (has("description")) actions.add("edit");
  if (has("backgroundColor", "backgroundTransparent")) actions.add("changeBackground");
  if (has("canvasWidth", "canvasHeight")) actions.add("resize");
  if (actions.size === 0) actions.add("edit");
  return [...actions];
}

/** Fields that describe the canvas itself; frozen once drawing has started (F8). */
const CANVAS_FIELDS = [
  "canvasWidth",
  "canvasHeight",
  "backgroundColor",
  "backgroundTransparent",
] as const;

function canvasLocked() {
  return new ApiError(
    409,
    "CANVAS_LOCKED",
    "The canvas size and background can't be changed after drawing has started on this canvas.",
  );
}

/**
 * F8: records that artwork was saved locally on some device. Owner or editor only (viewers
 * can't draw). Idempotent and race-safe: the first request sets the timestamp; every later or
 * concurrent request returns that same timestamp. Carries no artwork: the route accepts no body.
 * Doesn't touch `updatedAt` or `lastEditedBy` (it isn't an edit of the project's settings).
 */
export async function markDrawingStarted(userId: string, projectId: string): Promise<Date> {
  const { project } = await loadForAction(userId, projectId, "edit");
  if (project.drawingStartedAt) return project.drawingStartedAt;
  const now = new Date();
  const set = await Project.findOneAndUpdate(
    { _id: project._id, deletedAt: null, drawingStartedAt: null },
    { $set: { drawingStartedAt: now } },
    { returnDocument: "after", timestamps: false },
  )
    .select({ drawingStartedAt: 1 })
    .lean<{ drawingStartedAt: Date }>();
  if (set) return set.drawingStartedAt;
  // Lost the race (or the project was trashed meanwhile): report the stored value.
  const current = await Project.findOne({ _id: project._id, deletedAt: null })
    .select({ drawingStartedAt: 1 })
    .lean<{ drawingStartedAt?: Date | null }>();
  if (!current?.drawingStartedAt) throw ApiError.notFound("Project not found");
  return current.drawingStartedAt;
}

export async function renameProject(userId: string, projectId: string, raw: unknown) {
  const { name } = RenameProjectInput.parse(raw);
  return updateProject(userId, projectId, { name });
}

/**
 * Copies a project into the caller's canvases (counts toward their limit). `copyArtwork`
 * (lib/sync/service.ts `canvasCopier`, passed in by the route) copies the server copy of the
 * artwork: it is read and its layers counted first, the count is checked against the new
 * owner's layer limit in the duplicate transaction (refused: 403 LAYER_LIMIT, nothing is
 * created), and exactly what was counted is written in that same transaction. Failures
 * abort the project, quota reservation and artwork together, never returning a blank copy.
 */
export async function duplicateProject(
  userId: string,
  projectId: string,
  raw: unknown,
  copyArtwork?: {
    prepare: (src: { _id: unknown; roomId?: unknown }) => Promise<CanvasCopy | null>;
    write: (copy: CanvasCopy, to: Types.ObjectId, session?: ClientSession) => Promise<boolean>;
  },
): Promise<ProjectDTO> {
  const input = DuplicateProjectInput.parse(raw);
  const { project: src } = await loadForAction(userId, projectId, "duplicate");
  const me = oid(userId, false);
  const suffix = " (copy)";
  const name = input.name ?? `${src.name.slice(0, NAME_MAX - suffix.length)}${suffix}`;

  const art = copyArtwork ? await copyArtwork.prepare(src) : null;

  const copy = await withTxn(async (session) => {
    await reserveSlot(me, session);
    if (art) await assertCopyAllowed(art, me, session);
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
          // The artwork is copied below (the server copy, as last saved). The thumbnail
          // isn't: the copy's first open renders one from the copied artwork.
          lastEditedBy: me,
          drawingStartedAt: art ? new Date() : null,
        },
      ],
      { session },
    );
    if (art && copyArtwork && !(await copyArtwork.write(art, doc._id, session)))
      throw new ApiError(503, "COPY_FAILED", "The artwork could not be copied. Please retry.");
    const openedAt = await recordOpen(me, doc._id, session);
    return { project: doc.toObject() as LeanProject, openedAt };
  });
  return (
    await toDTOs([copy.project], userId, new Map([[copy.project._id.toString(), copy.openedAt]]))
  )[0];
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

/**
 * Restores a soft-deleted project. Owner only. Restoring adds a canvas back, so it needs a
 * free slot like a new one (no exemption, even after a downgrade): when there is none, the
 * error says how many to delete and how long the canvas stays in "Recently deleted"
 * (`details.keptUntil`: at least TRASH_KEEP_DAYS after it was deleted).
 */
export async function restoreProject(userId: string, projectId: string): Promise<ProjectDTO> {
  const { project } = await loadForAction(userId, projectId, "restore", { allowDeleted: true });
  if (!project.deletedAt) return (await toDTOs([project], userId))[0];
  let restored: LeanProject;
  try {
    restored = await withTxn(async (session) => {
      await reserveSlot(project.ownerId as Types.ObjectId, session);
      const doc = await Project.findOneAndUpdate(
        { _id: project._id, deletedAt: trusted({ $ne: null }) },
        { $set: { deletedAt: null } },
        { session, returnDocument: "after", timestamps: false },
      ).lean<LeanProject>();
      if (!doc) throw ApiError.conflict("Project was already restored");
      return doc;
    });
  } catch (err) {
    if (err instanceof ApiError && err.code === LIMIT_REACHED_CODE) {
      const { limit, used } = err.details as { limit: number; used: number };
      const keptUntil = new Date(
        new Date(project.deletedAt).getTime() + TRASH_KEEP_DAYS * 24 * 60 * 60 * 1000,
      );
      throw new ApiError(409, LIMIT_REACHED_CODE, restoreBlockedMessage(used, limit), {
        limit,
        used,
        keptUntil: keptUntil.toISOString(),
      });
    }
    throw err;
  }
  return (await toDTOs([restored], userId))[0];
}

/** Permanently deletes a project that is already in "Recently deleted". Owner only. */
export async function purgeProject(userId: string, projectId: string): Promise<void> {
  const { project } = await loadForAction(userId, projectId, "delete", { allowDeleted: true });
  if (!project.deletedAt) {
    throw ApiError.conflict("Move the project to Recently deleted before deleting it permanently");
  }
  // Atomic: the returned document is the state at deletion time, so its thumbnail id is the
  // one actually referenced then (not a stale copy read before a concurrent upload).
  await deleteProjectForGood({
    _id: project._id,
    ownerId: project.ownerId,
    deletedAt: trusted({ $ne: null }),
  });
}

/** Everything a deleted project leaves behind: opens, artwork (room history or solo document), files. */
async function removeProjectData(projectId: Types.ObjectId) {
  const jobId = DELETE_JOB_PREFIX + projectId.toString();
  const intent = await Job.findById(jobId)
    .select({ lastResult: 1 })
    .lean<{ lastResult?: { roomId?: string | null } }>();
  await ProjectOpen.deleteMany({ projectId });
  await deleteCanvasState(projectId);
  await RoomLive.deleteMany({ projectId });
  // Clear live membership pointers; historical game entries remain historical records.
  if (intent?.lastResult?.roomId)
    await Room.updateOne(
      { _id: new Types.ObjectId(intent.lastResult.roomId), "participants.canvasId": projectId },
      { $set: { "participants.$[p].canvasId": null }, $inc: { rev: 1 } },
      { arrayFilters: [{ "p.canvasId": projectId }] },
    );
  // The project no longer exists, so no file of it can be referenced: remove them all,
  // including any left by an upload that lost a race. In-flight uploads fail their
  // reference update and delete their own file.
  // Unlike best-effort thumbnail replacement GC, permanent cleanup must propagate
  // errors so the durable retry intent is not removed prematurely.
  const files = await storage.listByProject("thumbnails", projectId.toString());
  // GridFS deletes metadata before chunks. Keep the IDs durably before touching
  // either, so retry can remove orphan chunks even when metadata already vanished.
  const saved = await Job.updateOne(
    { _id: jobId },
    { $addToSet: { "lastResult.fileIds": { $each: files.map((file) => file.id) } } },
  );
  if (!saved.matchedCount) return; // another cleanup completed this intent
  const job = await Job.findById(jobId)
    .select({ lastResult: 1 })
    .lean<{ lastResult?: { fileIds?: string[] } }>();
  for (const id of job?.lastResult?.fileIds ?? []) await storage.delete("thumbnails", id);
}

const DELETE_JOB_PREFIX = "project-delete:";

/** Safe after a crash/partial failure: only a durable deletion intent authorizes retry. */
export async function retryProjectDeletion(projectId: Types.ObjectId): Promise<void> {
  const _id = DELETE_JOB_PREFIX + projectId.toString();
  if (!(await Job.exists({ _id }))) return;
  if (await Project.exists({ _id: projectId })) throw new Error("Deletion project still exists");
  await removeProjectData(projectId);
  await Job.deleteOne({ _id });
}

/** Indexed keyset page; retained/failed jobs cannot starve later jobs in this run. */
export async function pendingProjectDeletions(after: string | null, limit: number) {
  const rows = await Job.find({
    _id: trusted({
      $gt: after ?? DELETE_JOB_PREFIX,
      $lt: DELETE_JOB_PREFIX + "\uffff",
    }),
  })
    .sort({ _id: 1 })
    .limit(limit)
    .select({ _id: 1 })
    .lean();
  return rows.map(({ _id }) => ({
    key: _id,
    projectId: new Types.ObjectId(_id.slice(DELETE_JOB_PREFIX.length)),
  }));
}

/**
 * For the daily job: deletes a project for good if it still matches `filter` (checked in the
 * same step as the delete, so a project changed meanwhile stays), with everything it leaves
 * behind. A project that wasn't in "Recently deleted" gives its owner's slot back.
 * Automatic callers must select a policy; explicit purge/account deletion omits it.
 */
export async function deleteProjectForGood(
  filter: { _id: Types.ObjectId } & Record<string, unknown>,
  automatic?: "empty-room" | "trash",
): Promise<boolean> {
  const hint = await Project.findById(filter._id).select({ ownerId: 1 }).lean();
  if (!hint) {
    await retryProjectDeletion(filter._id);
    return false;
  }
  const removed = await withTxn(async (session) => {
    // Room appends share this first owner write; solo saves conflict on the project
    // deletion itself. A conflict retries and repeats classification before deleting.
    if (!(await gateOwner(hint.ownerId, session))) return null;
    const candidate = await Project.findOne({ ...filter, ownerId: hint.ownerId })
      .session(session)
      .lean<LeanProject>();
    if (!candidate) return null;
    if (automatic) {
      if (
        automatic === "empty-room" &&
        (!candidate.roomId || (await Room.exists({ _id: candidate.roomId }).session(session)))
      )
        return null;
      // Classify inside this transaction's snapshot. Its first write (the owner gate above)
      // conflicts with room appends, and the delete below with solo saves, so a change that
      // lands after this read aborts and retries the whole classification.
      const state = await canvasCleanupStatus(candidate._id, session);
      if (state === "preserve" || (automatic === "empty-room" && state !== "empty")) return null;
    }
    const p = await Project.findOneAndDelete(
      { ...filter, ownerId: hint.ownerId },
      { session },
    ).lean<LeanProject>();
    if (p && !p.deletedAt) await releaseSlot(p.ownerId as Types.ObjectId, session);
    if (p)
      await Job.updateOne(
        { _id: DELETE_JOB_PREFIX + p._id.toString() },
        {
          $setOnInsert: {
            leaseUntil: new Date(0),
            lastResult: { kind: "project-delete", roomId: p.roomId?.toString() ?? null },
          },
        },
        { upsert: true, session },
      );
    return p;
  });
  if (!removed) return false;
  await retryProjectDeletion(removed._id);
  return true;
}

/** Records that the user opened the project (their own activity only). */
export async function markOpened(userId: string, projectId: string): Promise<void> {
  const { project } = await loadForAction(userId, projectId, "view");
  await recordOpen(oid(userId, false), project._id);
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

/** Files older than this that the project doesn't reference are garbage. */
export const THUMBNAIL_GC_GRACE_MS = 10 * 60 * 1000;

function logWarn(msg: string, err: unknown) {
  console.error(JSON.stringify({ level: "warn", msg, err: errorSummary(err) }));
}

async function deleteFileQuietly(id: string) {
  try {
    await storage.delete("thumbnails", id);
  } catch (err) {
    // Left for the garbage sweep; never fail the request over cleanup.
    logWarn("thumbnail delete failed", err);
  }
}

export async function deleteProjectFiles(projectId: string) {
  try {
    const files = await storage.listByProject("thumbnails", projectId);
    await Promise.all(files.map((f) => deleteFileQuietly(f.id)));
  } catch (err) {
    logWarn("thumbnail cleanup failed", err);
  }
}

/**
 * Deletes this project's thumbnail files that it doesn't reference and that are older than
 * the grace period. The grace period protects uploads in flight (stored, reference not yet
 * set); the reference is read *after* listing, so the current file is never deleted: a file
 * can only become current through an upload, and uploads are always newer than the grace.
 */
export async function sweepThumbnails(projectId: string, now = new Date()): Promise<number> {
  const candidates = await storage.listByProject("thumbnails", projectId, {
    uploadedBefore: new Date(now.getTime() - THUMBNAIL_GC_GRACE_MS),
  });
  if (candidates.length === 0) return 0;
  const current = await Project.findById(projectId)
    .select({ thumbnailFileId: 1 })
    .lean<{ thumbnailFileId?: Types.ObjectId | null }>();
  const keep = current?.thumbnailFileId?.toString();
  const garbage = candidates.filter((f) => f.id !== keep);
  await Promise.all(garbage.map((f) => deleteFileQuietly(f.id)));
  return garbage.length;
}

function validateThumbnail(bytes: Uint8Array) {
  if (bytes.byteLength === 0) throw ApiError.badRequest("Empty image");
  if (bytes.byteLength > THUMBNAIL_MAX_BYTES) {
    throw new ApiError(413, "PAYLOAD_TOO_LARGE", "Thumbnail is too large");
  }
  const contentType = sniffImageType(bytes);
  if (!contentType) throw ApiError.badRequest("Thumbnail must be a PNG or WebP image");
  return contentType;
}

/**
 * Replaces the project's thumbnail. Safe under concurrent uploads, deletes and purges:
 *
 * 1. Authorize first, so non-editors never get to send a body (`source` is read after).
 * 2. Store the new immutable file.
 * 3. Swap the reference atomically and get the *previous* value back
 *    (`findOneAndUpdate` with `returnDocument: "before"`). Each upload therefore deletes
 *    exactly the file it replaced, which nobody references any more.
 * 4. If the swap matched nothing (project trashed or purged meanwhile) or failed, delete
 *    our own file, so a project never references a deleted file and no orphan remains.
 * 5. Sweep leftovers older than the grace period (crashes, failed deletes).
 */
export async function setThumbnail(
  userId: string,
  projectId: string,
  source: Uint8Array | (() => Promise<Uint8Array>),
): Promise<ProjectDTO> {
  const { project } = await loadForAction(userId, projectId, "edit");
  const bytes = typeof source === "function" ? await source() : source;
  const contentType = validateThumbnail(bytes);

  const file = await storage.put("thumbnails", bytes, {
    projectId: project._id.toString(),
    createdBy: userId,
    contentType,
  });

  let before: LeanProject | null;
  try {
    before = await Project.findOneAndUpdate(
      { _id: project._id, deletedAt: null },
      { $set: { thumbnailFileId: new Types.ObjectId(file.id) } },
      { returnDocument: "before", timestamps: false },
    ).lean<LeanProject>();
  } catch (err) {
    await deleteFileQuietly(file.id);
    throw err;
  }
  if (!before) {
    await deleteFileQuietly(file.id);
    throw ApiError.notFound("Project not found");
  }

  const replaced = before.thumbnailFileId?.toString();
  if (replaced && replaced !== file.id) await deleteFileQuietly(replaced);
  await sweepThumbnails(project._id.toString()).catch((err) => logWarn("thumbnail sweep", err));

  const updated: LeanProject = { ...before, thumbnailFileId: new Types.ObjectId(file.id) };
  return (await toDTOs([updated], userId))[0];
}

export async function openThumbnail(userId: string, projectId: string) {
  const { project, role } = await loadForAction(userId, projectId, "view", {
    allowDeleted: true,
  });
  // Trash is private to the owner: collaborators lose access to a trashed project,
  // including its thumbnail.
  if (project.deletedAt && role !== "owner") throw ApiError.notFound("Project not found");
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
