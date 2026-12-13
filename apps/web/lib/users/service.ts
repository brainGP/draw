import "server-only";
import { trusted, Types } from "mongoose";
import { ApiError } from "@/lib/api/errors";
import { connectDB } from "@/lib/db/connect";
import { renameInRooms } from "@/lib/rooms/service";
import { User } from "@/models/User";
import { normalizeUsername, suggestUsername, USERNAME_MAX, usernameProblem } from "./username";

export type UsernameCheck = { username: string; available: boolean; problem: string | null };

const TAKEN = "That username is taken";

/** Whether `raw` could be this user's username (their own current name counts as free). */
export async function checkUsername(userId: string, raw: string): Promise<UsernameCheck> {
  const username = normalizeUsername(raw);
  const problem = usernameProblem(username);
  if (problem) return { username, available: false, problem };
  await connectDB();
  const other = await takenByOther(username, new Types.ObjectId(userId));
  return { username, available: !other, problem: other ? TAKEN : null };
}

/**
 * Sets the username. Uniqueness is the unique index's job (two people racing for one name:
 * the second write fails with a duplicate key and gets the "taken" answer).
 */
export async function setUsername(userId: string, raw: string): Promise<string> {
  const username = normalizeUsername(raw);
  const problem = usernameProblem(username);
  if (problem) throw ApiError.badRequest(problem, { fields: { username: problem } });
  await connectDB();
  const _id = new Types.ObjectId(userId);
  const before = await User.findById(_id).select({ username: 1 }).lean<{ username?: string }>();
  if (!before) throw ApiError.unauthorized();
  if (before.username === username) return username;
  // The index is the real guard; this read gives the friendly answer in the common case.
  if (await takenByOther(username, _id)) {
    throw new ApiError(409, "USERNAME_TAKEN", TAKEN, { fields: { username: TAKEN } });
  }
  try {
    await User.updateOne({ _id }, { $set: { username } }, { runValidators: true });
  } catch (err) {
    if ((err as { code?: number }).code === 11000) {
      throw new ApiError(409, "USERNAME_TAKEN", TAKEN, { fields: { username: TAKEN } });
    }
    throw err;
  }
  await renameInRooms(userId, username);
  return username;
}

function takenByOther(username: string, self: Types.ObjectId) {
  return User.exists({ username, _id: trusted({ $ne: self }) });
}

/** A free username to start from: the suggestion from their name, or it plus a number. */
export async function suggestFreeUsername(user: {
  id: string;
  name: string | null;
  email: string;
}): Promise<string> {
  const base = suggestUsername(user.name, user.email);
  await connectDB();
  const self = new Types.ObjectId(user.id);
  for (let i = 0; i < 4; i++) {
    const tail = i === 0 ? "" : String(Math.floor(10 + Math.random() * (i < 2 ? 90 : 9990)));
    const candidate = base.slice(0, USERNAME_MAX - tail.length) + tail;
    if (!usernameProblem(candidate) && !(await takenByOther(candidate, self))) return candidate;
  }
  return base; // the dialog says it's taken and they pick another
}
