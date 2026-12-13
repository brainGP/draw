import "server-only";
import { trusted, Types, type ClientSession } from "mongoose";
import { ApiError } from "@/lib/api/errors";
import type { CurrentUser } from "@/lib/auth/session";
import { connectDB } from "@/lib/db/connect";
import {
  addRoomCollaborator,
  createRoomCanvases,
  inTransaction,
  setRoomCollaboratorRole,
  type RoomCanvasSpec,
} from "@/lib/projects/service";
import { initialCanvasUpdate } from "@/lib/sync/init-doc";
import { CanvasUpdate } from "@/models/CanvasUpdate";
import { Room, type RoomDoc } from "@/models/Room";
import { generateRoomCode, normalizeRoomCode } from "./codes";
import {
  MAX_OPEN_ROOMS_PER_HOST,
  PARTICIPANT_COLORS,
  ROOM_MAX_PARTICIPANTS,
  ROOM_TTL_MS,
  ROUND_MINUTES_DEFAULT,
  ROUND_SECONDS_DEFAULT,
  roundSecondsOf,
} from "./constants";
import { advance, resolveRounds, type ScheduleRoom } from "./schedule";
import { CreateRoomInput, RoomActionInput, type RoomDTO, type RoomPreviewDTO } from "./schemas";

type Participant = {
  userId: Types.ObjectId;
  name: string;
  image: string | null;
  color: string;
  joinedAt: Date;
  canvasId: Types.ObjectId | null;
};
type JoinRequest = {
  userId: Types.ObjectId;
  name: string;
  image: string | null;
  at: Date;
  status: "pending" | "declined";
};
export type LeanRoom = Omit<RoomDoc, "participants" | "requests"> & {
  _id: Types.ObjectId;
  participants: Participant[];
  requests?: JoinRequest[];
  createdAt: Date;
  updatedAt: Date;
};

const DEFAULT_CANVAS = { width: 1920, height: 1080 };
const DEFAULT_ROOM_NOUN = {
  shared: "drawing room",
  "side-by-side": "studio",
  relay: "relay game",
} as const;

function roomOid(id: string): Types.ObjectId {
  if (!/^[a-f0-9]{24}$/i.test(id)) throw ApiError.notFound("Room not found");
  return new Types.ObjectId(id);
}

/**
 * The name the others see: the person's username, or (before they've picked one) their
 * account name. Copied into the room at join; `renameInRooms` updates it.
 */
export function displayName(user: Pick<CurrentUser, "name" | "email" | "username">): string {
  if (user.username) return user.username;
  return (user.name ?? user.email.split("@")[0] ?? "Someone").trim().slice(0, 40) || "Someone";
}

/**
 * After a username change: the new name everywhere the person is listed in a room that is
 * still going (participant or pending join request). Ended rooms keep the old name, like a
 * signature on a finished drawing.
 */
export async function renameInRooms(userId: string, name: string): Promise<void> {
  const _id = new Types.ObjectId(userId);
  await Promise.all([
    Room.updateMany(
      { "participants.userId": _id, status: trusted({ $ne: "ended" }) },
      { $set: { "participants.$[p].name": name }, $inc: { rev: 1 } },
      { arrayFilters: [{ "p.userId": _id }] },
    ),
    Room.updateMany(
      { "requests.userId": _id, status: trusted({ $ne: "ended" }) },
      { $set: { "requests.$[q].name": name }, $inc: { rev: 1 } },
      { arrayFilters: [{ "q.userId": _id }] },
    ),
  ]);
}

/* -------------------------------------------------------------------- DTOs */

export function toRoomDTO(r: LeanRoom, now = new Date()): RoomDTO {
  return {
    id: r._id.toString(),
    code: r.code,
    name: r.name,
    mode: r.mode,
    status: r.status,
    hostId: r.hostId.toString(),
    settings: {
      roundSeconds: roundSecondsOf(r.settings),
      rounds: r.settings?.rounds ?? 0,
      canvasWidth: r.settings?.canvasWidth ?? DEFAULT_CANVAS.width,
      canvasHeight: r.settings?.canvasHeight ?? DEFAULT_CANVAS.height,
      backgroundColor: r.settings?.backgroundColor ?? "#ffffff",
    },
    participants: r.participants.map((p) => ({
      userId: p.userId.toString(),
      name: p.name || "Someone",
      image: p.image ?? null,
      color: p.color,
      canvasId: p.canvasId ? p.canvasId.toString() : null,
    })),
    requests: (r.requests ?? [])
      .filter((q) => q.status === "pending")
      .map((q) => ({
        userId: q.userId.toString(),
        name: q.name || "Someone",
        image: q.image ?? null,
      })),
    round: r.round ?? 0,
    totalRounds: r.totalRounds ?? 0,
    roundEndsAt: r.roundEndsAt ? r.roundEndsAt.toISOString() : null,
    pausedRemainingMs: r.pausedRemainingMs ?? null,
    startedAt: r.startedAt ? r.startedAt.toISOString() : null,
    endedAt: r.endedAt ? r.endedAt.toISOString() : null,
    expiresAt: r.expiresAt.toISOString(),
    serverNow: now.toISOString(),
    rev: r.rev ?? 0,
  };
}

/** The schedule's view of a room (string ids, epoch ms). */
export function scheduleOf(r: LeanRoom): ScheduleRoom {
  return {
    mode: r.mode,
    status: r.status,
    participants: r.participants.map((p) => ({
      userId: p.userId.toString(),
      canvasId: p.canvasId ? p.canvasId.toString() : null,
    })),
    round: r.round ?? 0,
    totalRounds: r.totalRounds ?? 0,
    roundMs: roundSecondsOf(r.settings) * 1000,
    roundEndsAt: r.roundEndsAt ? r.roundEndsAt.getTime() : null,
  };
}

function isParticipant(r: LeanRoom, userId: string) {
  return r.participants.some((p) => p.userId.toString() === userId);
}

/* --------------------------------------------------------------- loading */

/**
 * Reads a room and brings a running relay's clock up to date: rounds that ran out are
 * advanced (compare-and-set on `rev`, so many clients asking at 0:00 advance it once) and
 * the game ends after its last round.
 */
export async function loadRoomFresh(
  roomId: Types.ObjectId,
  now = new Date(),
): Promise<LeanRoom | null> {
  await connectDB();
  for (let attempt = 0; attempt < 4; attempt++) {
    const room = await Room.findById(roomId).lean<LeanRoom>();
    if (!room) return null;
    if (room.mode !== "relay" || room.status !== "live") return room;
    const s = scheduleOf(room);
    const a = advance(s, now.getTime());
    if (!a.changed) return room;
    if (a.ended) {
      const ended = await finishRoom(room, now);
      if (ended) return ended;
      continue;
    }
    const updated = await Room.findOneAndUpdate(
      { _id: room._id, rev: room.rev },
      { $set: { round: a.round, roundEndsAt: new Date(a.roundEndsAt!) }, $inc: { rev: 1 } },
      { returnDocument: "after" },
    ).lean<LeanRoom>();
    if (updated) return updated;
  }
  return Room.findById(roomId).lean<LeanRoom>();
}

/** Ends a room (compare-and-set). Relay canvases go back to their starters. */
async function finishRoom(room: LeanRoom, now: Date): Promise<LeanRoom | null> {
  const ended = await Room.findOneAndUpdate(
    { _id: room._id, rev: room.rev, status: trusted({ $ne: "ended" }) },
    {
      $set: { status: "ended", endedAt: now, roundEndsAt: null, pausedRemainingMs: null },
      $inc: { rev: 1 },
    },
    { returnDocument: "after" },
  ).lean<LeanRoom>();
  if (ended && ended.mode === "relay") {
    await setRoomCollaboratorRole(
      ended.participants.map((p) => p.canvasId).filter((c): c is Types.ObjectId => !!c),
      "viewer",
    );
  }
  return ended;
}

async function participantRoom(userId: string, roomId: string): Promise<LeanRoom> {
  const room = await loadRoomFresh(roomOid(roomId));
  // Not in the room looks the same as no room (codes are the only way in).
  if (!room || !isParticipant(room, userId)) throw ApiError.notFound("Room not found");
  return room;
}

export async function getRoom(userId: string, roomId: string): Promise<RoomDTO> {
  return toRoomDTO(await participantRoom(userId, roomId));
}

/** The room for a participant (used by the stream and write checks). */
export async function getRoomForParticipant(userId: string, roomId: string): Promise<LeanRoom> {
  return participantRoom(userId, roomId);
}

/**
 * By code, for the room page: the full room for a participant, a preview for someone who
 * has the code but hasn't joined, or null when no live room has that code.
 */
export async function findRoomByCode(
  userId: string,
  rawCode: string,
): Promise<{ room: RoomDTO } | { preview: RoomPreviewDTO } | null> {
  const code = normalizeRoomCode(rawCode);
  if (!code) return null;
  await connectDB();
  const found = await Room.findOne({ code, expiresAt: trusted({ $gt: new Date() }) })
    .select({ _id: 1 })
    .lean<{ _id: Types.ObjectId }>();
  if (!found) return null;
  const room = await loadRoomFresh(found._id);
  if (!room) return null;
  if (isParticipant(room, userId)) return { room: toRoomDTO(room) };
  const host = room.participants.find((p) => p.userId.equals(room.hostId));
  return {
    preview: {
      code: room.code,
      name: room.name,
      mode: room.mode,
      status: room.status,
      hostName: host?.name || "Someone",
      people: room.participants.length,
      joinable: joinableReason(room) === null,
      needsApproval: needsApproval(room),
      request: room.requests?.find((q) => q.userId.toString() === userId)?.status ?? null,
    },
  };
}

export async function listMyRooms(userId: string): Promise<RoomDTO[]> {
  await connectDB();
  const me = new Types.ObjectId(userId);
  const rooms = await Room.find({
    "participants.userId": me,
    status: trusted({ $ne: "ended" }),
    expiresAt: trusted({ $gt: new Date() }),
  })
    .sort({ updatedAt: -1 })
    .limit(10)
    .lean<LeanRoom[]>();
  return rooms.map((r) => toRoomDTO(r));
}

/* --------------------------------------------------------------- changes */

export async function createRoom(user: CurrentUser, raw: unknown): Promise<RoomDTO> {
  const input = CreateRoomInput.parse(raw);
  await connectDB();
  const me = new Types.ObjectId(user.id);
  const open = await Room.countDocuments({
    hostId: me,
    status: trusted({ $ne: "ended" }),
    expiresAt: trusted({ $gt: new Date() }),
  });
  if (open >= MAX_OPEN_ROOMS_PER_HOST) {
    throw ApiError.conflict(
      `You already host ${MAX_OPEN_ROOMS_PER_HOST} open rooms. End one before starting another.`,
    );
  }
  const name = input.name ?? `${displayName(user)}'s ${DEFAULT_ROOM_NOUN[input.mode]}`;
  const now = new Date();
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const [doc] = await Room.create([
        {
          code: generateRoomCode(),
          name: name.slice(0, 60),
          hostId: me,
          mode: input.mode,
          settings: {
            roundMinutes: input.roundMinutes ?? ROUND_MINUTES_DEFAULT,
            roundSeconds:
              input.roundSeconds ??
              (input.roundMinutes ? input.roundMinutes * 60 : ROUND_SECONDS_DEFAULT),
            rounds: input.rounds ?? 0,
            canvasWidth: input.canvasWidth ?? DEFAULT_CANVAS.width,
            canvasHeight: input.canvasHeight ?? DEFAULT_CANVAS.height,
            backgroundColor: input.backgroundColor ?? "#ffffff",
          },
          participants: [
            {
              userId: me,
              name: displayName(user),
              image: user.image,
              color: PARTICIPANT_COLORS[0],
              joinedAt: now,
            },
          ],
          expiresAt: new Date(now.getTime() + ROOM_TTL_MS),
        },
      ]);
      return toRoomDTO(doc.toObject() as LeanRoom);
    } catch (err) {
      // A code collision (unique index): try another code.
      if ((err as { code?: number }).code === 11000) continue;
      throw err;
    }
  }
  throw new ApiError(503, "SERVICE_UNAVAILABLE", "Couldn't make a room code. Try again.");
}

function joinableReason(room: LeanRoom): string | null {
  if (room.status === "ended") return "This room has ended.";
  if (room.participants.length >= ROOM_MAX_PARTICIPANTS)
    return `This room is full (${ROOM_MAX_PARTICIPANTS} people).`;
  if (room.status !== "lobby" && room.mode === "relay")
    return "This relay game has already started. Ask the host to make a new room.";
  return null;
}

/** After the start, newcomers ask and the host admits them (not in relay games). */
function needsApproval(room: LeanRoom) {
  return room.status === "live" || room.status === "paused";
}

const MAX_REQUESTS = 20;

export async function joinRoom(
  user: CurrentUser,
  rawCode: string,
): Promise<{ room: RoomDTO } | { pending: true; code: string }> {
  const code = normalizeRoomCode(rawCode);
  if (!code) throw ApiError.badRequest("Room codes are 8 letters and numbers, like K7MQ-2XDP");
  await connectDB();
  const me = new Types.ObjectId(user.id);
  for (let attempt = 0; attempt < 4; attempt++) {
    const room = await Room.findOne({
      code,
      expiresAt: trusted({ $gt: new Date() }),
    }).lean<LeanRoom>();
    if (!room) throw ApiError.notFound("No room has that code. Check it and try again.");
    if (isParticipant(room, user.id)) return { room: toRoomDTO(room) };
    const why = joinableReason(room);
    if (why) throw ApiError.conflict(why);

    if (needsApproval(room)) {
      // Started: ask the host. Asking again after a "no" asks again.
      const mine = room.requests?.find((q) => q.userId.equals(me));
      if (mine?.status === "pending") return { pending: true, code: room.code };
      const others = (room.requests ?? []).filter((q) => !q.userId.equals(me));
      if (others.filter((q) => q.status === "pending").length >= MAX_REQUESTS)
        throw ApiError.conflict("Too many people are waiting to join. Try again soon.");
      const asked = await Room.findOneAndUpdate(
        { _id: room._id, rev: room.rev },
        {
          $set: {
            requests: [
              ...others,
              {
                userId: me,
                name: displayName(user),
                image: user.image,
                at: new Date(),
                status: "pending",
              },
            ],
          },
          $inc: { rev: 1 },
        },
        { returnDocument: "after" },
      ).lean<LeanRoom>();
      if (!asked) continue;
      return { pending: true, code: room.code };
    }

    const used = new Set(room.participants.map((p) => p.color));
    const color =
      PARTICIPANT_COLORS.find((c) => !used.has(c)) ??
      PARTICIPANT_COLORS[room.participants.length % PARTICIPANT_COLORS.length];
    const shared = room.status !== "lobby" ? (room.participants[0]?.canvasId ?? null) : null;
    const updated = await Room.findOneAndUpdate(
      { _id: room._id, rev: room.rev },
      {
        $push: {
          participants: {
            userId: me,
            name: displayName(user),
            image: user.image,
            color,
            joinedAt: new Date(),
            canvasId: shared,
          },
        },
        $inc: { rev: 1 },
      },
      { returnDocument: "after" },
    ).lean<LeanRoom>();
    if (!updated) continue; // someone else changed the room first: re-check and retry
    if (shared) await addRoomCollaborator(shared, me, "editor", room.hostId);
    return { room: toRoomDTO(updated) };
  }
  throw ApiError.conflict("The room is busy. Try again.");
}

export async function roomAction(
  user: CurrentUser,
  roomId: string,
  raw: unknown,
): Promise<RoomDTO> {
  const input = RoomActionInput.parse(raw);
  const room = await participantRoom(user.id, roomId);
  const isHost = room.hostId.toString() === user.id;
  const hostOnly = () => {
    if (!isHost) throw ApiError.forbidden("Only the host can do that");
  };
  const now = new Date();
  const cas = async (update: Record<string, unknown>) => {
    const res = await Room.findOneAndUpdate(
      { _id: room._id, rev: room.rev },
      { ...update, $inc: { rev: 1 } },
      { returnDocument: "after", runValidators: true },
    ).lean<LeanRoom>();
    if (!res) throw ApiError.conflict("The room changed. Try again.");
    return res;
  };

  switch (input.action) {
    case "tick":
      return toRoomDTO(room);

    case "settings": {
      hostOnly();
      if (room.status !== "lobby") throw ApiError.conflict("Settings can't change once started");
      const set: Record<string, unknown> = {};
      if (input.name !== undefined) set.name = input.name;
      if (input.mode !== undefined) set.mode = input.mode;
      if (input.roundMinutes !== undefined) set["settings.roundSeconds"] = input.roundMinutes * 60;
      if (input.roundSeconds !== undefined) set["settings.roundSeconds"] = input.roundSeconds;
      for (const k of [
        "roundMinutes",
        "rounds",
        "canvasWidth",
        "canvasHeight",
        "backgroundColor",
      ] as const) {
        if (input[k] !== undefined) set[`settings.${k}`] = input[k];
      }
      return toRoomDTO(await cas({ $set: set }));
    }

    case "leave": {
      if (room.status !== "lobby") {
        throw ApiError.conflict("The game has started: close the page to stop drawing");
      }
      if (isHost) return toRoomDTO((await finishRoom(room, now)) ?? room); // host leaving closes it
      return toRoomDTO(
        await cas({ $pull: { participants: { userId: new Types.ObjectId(user.id) } } }),
      );
    }

    case "remove": {
      hostOnly();
      if (room.status !== "lobby") throw ApiError.conflict("People can't be removed once started");
      if (input.userId === user.id) throw ApiError.badRequest("Use Leave to leave your own room");
      return toRoomDTO(
        await cas({ $pull: { participants: { userId: new Types.ObjectId(input.userId) } } }),
      );
    }

    case "admit": {
      hostOnly();
      return toRoomDTO(await admit(room, input.userId, now));
    }

    case "decline": {
      hostOnly();
      const who = new Types.ObjectId(input.userId);
      if (!room.requests?.some((q) => q.userId.equals(who))) return toRoomDTO(room);
      return toRoomDTO(
        await cas({
          $set: {
            requests: (room.requests ?? []).map((q) =>
              q.userId.equals(who) ? { ...q, status: "declined" } : q,
            ),
          },
        }),
      );
    }

    case "start":
      hostOnly();
      return toRoomDTO(await startRoom(room, now));

    case "next": {
      hostOnly();
      if (room.mode !== "relay" || (room.status !== "live" && room.status !== "paused"))
        throw ApiError.conflict("There's no round to skip");
      const s = scheduleOf(room);
      if (room.round + 1 >= s.totalRounds) {
        return toRoomDTO((await finishRoom(room, now)) ?? room);
      }
      return toRoomDTO(
        await cas({
          $set: {
            status: "live",
            round: room.round + 1,
            roundEndsAt: new Date(now.getTime() + s.roundMs),
            pausedRemainingMs: null,
          },
        }),
      );
    }

    case "pause": {
      hostOnly();
      if (room.mode !== "relay" || room.status !== "live" || !room.roundEndsAt)
        throw ApiError.conflict("Only a running relay round can be paused");
      return toRoomDTO(
        await cas({
          $set: {
            status: "paused",
            pausedRemainingMs: Math.max(0, room.roundEndsAt.getTime() - now.getTime()),
            roundEndsAt: null,
          },
        }),
      );
    }

    case "resume": {
      hostOnly();
      if (room.status !== "paused") throw ApiError.conflict("The game isn't paused");
      return toRoomDTO(
        await cas({
          $set: {
            status: "live",
            roundEndsAt: new Date(now.getTime() + (room.pausedRemainingMs ?? 0)),
            pausedRemainingMs: null,
          },
        }),
      );
    }

    case "end":
      hostOnly();
      if (room.status === "ended") return toRoomDTO(room);
      return toRoomDTO((await finishRoom(room, now)) ?? room);
  }
}

/**
 * Starts a room: creates its canvases (with their first state) and, for a relay, starts the
 * clock. One transaction: either everyone has a canvas and the room is live, or nothing
 * changed.
 */
/**
 * Lets in someone who asked after the start: the shared canvas (as an editor), or in a
 * side-by-side room a canvas of their own that everyone else can watch (and theirs too).
 */
async function admit(room: LeanRoom, userId: string, now: Date): Promise<LeanRoom> {
  const who = new Types.ObjectId(userId);
  const requests = (room.requests ?? []).filter((q) => !q.userId.equals(who));
  const req = room.requests?.find((q) => q.userId.equals(who) && q.status === "pending");
  const cas = async (update: Record<string, unknown>, session?: ClientSession) => {
    const res = await Room.findOneAndUpdate(
      { _id: room._id, rev: room.rev },
      { ...update, $inc: { rev: 1 } },
      { returnDocument: "after", session },
    ).lean<LeanRoom>();
    if (!res) throw ApiError.conflict("The room changed. Try again.");
    return res;
  };
  if (isParticipant(room, userId)) return cas({ $set: { requests } });
  if (!req) throw ApiError.notFound("They're not waiting any more");
  if (!needsApproval(room) || room.mode === "relay")
    throw ApiError.conflict("This room can't take anyone new now");
  if (room.participants.length >= ROOM_MAX_PARTICIPANTS)
    throw ApiError.conflict(`This room is full (${ROOM_MAX_PARTICIPANTS} people).`);
  const used = new Set(room.participants.map((p) => p.color));
  const color =
    PARTICIPANT_COLORS.find((c) => !used.has(c)) ??
    PARTICIPANT_COLORS[room.participants.length % PARTICIPANT_COLORS.length];
  const person = {
    userId: who,
    name: req.name || "Someone",
    image: req.image ?? null,
    color,
    joinedAt: now,
  };

  if (room.mode === "shared") {
    const shared = room.participants[0]?.canvasId ?? null;
    const updated = await cas({
      $push: { participants: { ...person, canvasId: shared } },
      $set: { requests },
    });
    if (shared) await addRoomCollaborator(shared, who, "editor", room.hostId);
    return updated;
  }

  const spec: RoomCanvasSpec = {
    ownerId: who,
    ownerName: person.name,
    name: `${room.name} · ${person.name}`,
    roomId: room._id,
    canvasWidth: room.settings?.canvasWidth ?? DEFAULT_CANVAS.width,
    canvasHeight: room.settings?.canvasHeight ?? DEFAULT_CANVAS.height,
    backgroundColor: room.settings?.backgroundColor ?? "#ffffff",
    collaborators: room.participants.map((p) => ({ userId: p.userId, role: "viewer" as const })),
    addedBy: room.hostId,
  };
  const updated = await inTransaction(async (session) => {
    const [id] = await createRoomCanvases([spec], session);
    await CanvasUpdate.create(
      [
        {
          projectId: id,
          roomId: room._id,
          by: who,
          update: Buffer.from(
            initialCanvasUpdate({
              width: spec.canvasWidth,
              height: spec.canvasHeight,
              backgroundColor: spec.backgroundColor,
              ownerId: userId,
            }),
          ),
          compacted: true,
          createdAt: now,
        },
      ],
      { session, ordered: true },
    );
    return cas(
      { $push: { participants: { ...person, canvasId: id } }, $set: { requests } },
      session,
    );
  });
  // The newcomer watches everyone else's canvas.
  for (const p of room.participants)
    if (p.canvasId) await addRoomCollaborator(p.canvasId, who, "viewer", room.hostId);
  return updated;
}

async function startRoom(room: LeanRoom, now: Date): Promise<LeanRoom> {
  if (room.status !== "lobby") throw ApiError.conflict("This room has already started");
  const people = room.participants;
  if (room.mode === "relay" && people.length < 2) {
    throw ApiError.conflict("A relay needs at least 2 people. Share the code first.");
  }
  const settings = {
    canvasWidth: room.settings?.canvasWidth ?? DEFAULT_CANVAS.width,
    canvasHeight: room.settings?.canvasHeight ?? DEFAULT_CANVAS.height,
    backgroundColor: room.settings?.backgroundColor ?? "#ffffff",
  };
  const others = (owner: Participant, role: "editor" | "viewer") =>
    people.filter((p) => !p.userId.equals(owner.userId)).map((p) => ({ userId: p.userId, role }));
  const spec = (owner: Participant, name: string, role: "editor" | "viewer"): RoomCanvasSpec => ({
    ownerId: owner.userId,
    ownerName: owner.name,
    name,
    roomId: room._id,
    ...settings,
    collaborators: others(owner, role),
    addedBy: room.hostId,
  });
  const host = people.find((p) => p.userId.equals(room.hostId)) ?? people[0];
  const specs: RoomCanvasSpec[] =
    room.mode === "shared"
      ? [spec(host, room.name, "editor")]
      : people.map((p) =>
          spec(
            p,
            `${room.name} · ${p.name || "Someone"}`,
            room.mode === "relay" ? "editor" : "viewer",
          ),
        );

  const roundMs = roundSecondsOf(room.settings) * 1000;
  return inTransaction(async (session) => {
    const ids = await createRoomCanvases(specs, session);
    await CanvasUpdate.create(
      specs.map((s, i) => ({
        projectId: ids[i],
        roomId: room._id,
        by: s.ownerId,
        update: Buffer.from(
          initialCanvasUpdate({
            width: s.canvasWidth,
            height: s.canvasHeight,
            backgroundColor: s.backgroundColor,
            ownerId: s.ownerId.toString(),
          }),
        ),
        compacted: true, // everyone reads it on load; never broadcast
        createdAt: now,
      })),
      { session, ordered: true },
    );
    const participants = people.map((p, i) => ({
      ...p,
      canvasId: room.mode === "shared" ? ids[0] : ids[i],
    }));
    const relay = room.mode === "relay";
    const started = await Room.findOneAndUpdate(
      { _id: room._id, rev: room.rev, status: "lobby" },
      {
        $set: {
          status: "live",
          participants,
          startedAt: now,
          round: 0,
          totalRounds: relay ? resolveRounds(room.settings?.rounds ?? 0, people.length) : 0,
          roundEndsAt: relay ? new Date(now.getTime() + roundMs) : null,
          // The room (and its code) stays usable for a week of play from the start.
          expiresAt: new Date(now.getTime() + ROOM_TTL_MS),
        },
        $inc: { rev: 1 },
      },
      { session, returnDocument: "after" },
    ).lean<LeanRoom>();
    if (!started) throw ApiError.conflict("The room changed while starting. Try again.");
    return started;
  });
}
