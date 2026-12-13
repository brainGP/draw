import { isValidObjectId, Types } from "mongoose";
import type { Adapter, AdapterAccount, AdapterSession, AdapterUser } from "next-auth/adapters";
import { Account } from "@/models/Account";
import { Session } from "@/models/Session";
import { User } from "@/models/User";

/**
 * Auth.js adapter backed by our Mongoose models.
 *
 * Why not @auth/mongodb-adapter: it peers on the MongoDB driver v6, while Mongoose 9
 * ships driver v7. A small adapter avoids two drivers and keeps one schema definition
 * (users/accounts/sessions) that later phases extend.
 *
 * `ensureConnected` is awaited before every operation so the adapter works in any
 * serverless instance without a separate warm-up step.
 */
/** Sign in again at least this often, however active the session is (90 days). */
export const SESSION_MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;

export function MongooseAdapter(ensureConnected: () => Promise<unknown>): Adapter {
  type LeanUser = {
    _id: Types.ObjectId;
    name?: string | null;
    email: string;
    emailVerified?: Date | null;
    image?: string | null;
    username?: string | null;
  };
  type LeanSession = {
    sessionToken: string;
    userId: Types.ObjectId;
    expires: Date;
    createdAt?: Date;
  };

  const toUser = (u: LeanUser): AdapterUser => ({
    id: u._id.toString(),
    name: u.name ?? null,
    email: u.email,
    emailVerified: u.emailVerified ?? null,
    image: u.image ?? null,
    username: u.username ?? null,
  });
  const toSession = (s: LeanSession): AdapterSession => ({
    sessionToken: s.sessionToken,
    userId: s.userId.toString(),
    expires: s.expires,
  });
  const oid = (id: string) => (isValidObjectId(id) ? new Types.ObjectId(id) : null);
  const requireOid = (id: string) => {
    const _id = oid(id);
    if (!_id) throw new Error("MongooseAdapter: invalid user id");
    return _id;
  };

  return {
    async createUser(user) {
      await ensureConnected();
      const doc = await User.create({
        name: user.name ?? null,
        email: user.email,
        emailVerified: user.emailVerified ?? null,
        image: user.image ?? null,
      });
      return toUser(doc.toObject() as LeanUser);
    },

    async getUser(id) {
      await ensureConnected();
      const _id = oid(id);
      if (!_id) return null;
      const u = await User.findById(_id).lean<LeanUser>();
      return u ? toUser(u) : null;
    },

    async getUserByEmail(email) {
      await ensureConnected();
      const u = await User.findOne({ email: email.toLowerCase() }).lean<LeanUser>();
      return u ? toUser(u) : null;
    },

    async getUserByAccount({ provider, providerAccountId }) {
      await ensureConnected();
      const acc = await Account.findOne({ provider, providerAccountId })
        .select({ userId: 1 })
        .lean<{ userId: Types.ObjectId }>();
      if (!acc) return null;
      const u = await User.findById(acc.userId).lean<LeanUser>();
      return u ? toUser(u) : null;
    },

    async updateUser({ id, name, email, emailVerified, image }) {
      await ensureConnected();
      const update: Record<string, unknown> = {};
      if (name !== undefined) update.name = name;
      if (email !== undefined) update.email = email;
      if (emailVerified !== undefined) update.emailVerified = emailVerified;
      if (image !== undefined) update.image = image;
      const u = await User.findByIdAndUpdate(
        requireOid(id),
        { $set: update },
        {
          returnDocument: "after",
          runValidators: true,
        },
      ).lean<LeanUser>();
      if (!u) throw new Error("updateUser: user not found");
      return toUser(u);
    },

    async deleteUser(id) {
      await ensureConnected();
      const _id = oid(id);
      if (!_id) return;
      await Promise.all([
        Session.deleteMany({ userId: _id }),
        Account.deleteMany({ userId: _id }),
        User.deleteOne({ _id }),
      ]);
    },

    async linkAccount(account: AdapterAccount) {
      await ensureConnected();
      await Account.create({ ...account, userId: requireOid(account.userId) });
      return account;
    },

    async unlinkAccount({ provider, providerAccountId }) {
      await ensureConnected();
      await Account.deleteOne({ provider, providerAccountId });
    },

    async createSession({ sessionToken, userId, expires }) {
      await ensureConnected();
      const s = await Session.create({ sessionToken, userId: requireOid(userId), expires });
      return toSession(s.toObject() as LeanSession);
    },

    async getSessionAndUser(sessionToken) {
      if (typeof sessionToken !== "string") return null;
      await ensureConnected();
      const s = await Session.findOne({ sessionToken }).lean<LeanSession>();
      if (!s) return null;
      // Absolute lifetime: a session that keeps being used still ends after
      // SESSION_MAX_AGE_MS, so a stolen cookie can't live forever on the rolling expiry.
      if (s.createdAt && Date.now() - s.createdAt.getTime() > SESSION_MAX_AGE_MS) {
        await Session.deleteOne({ sessionToken });
        return null;
      }
      const u = await User.findById(s.userId).lean<LeanUser>();
      if (!u) return null;
      return { session: toSession(s), user: toUser(u) };
    },

    async updateSession({ sessionToken, expires }) {
      await ensureConnected();
      if (!expires) return null;
      const s = await Session.findOneAndUpdate(
        { sessionToken },
        { $set: { expires } },
        { returnDocument: "after" },
      ).lean<LeanSession>();
      return s ? toSession(s) : null;
    },

    async deleteSession(sessionToken) {
      await ensureConnected();
      await Session.deleteOne({ sessionToken });
    },
  };
}
