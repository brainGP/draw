import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { MongooseAdapter, SESSION_MAX_AGE_MS } from "@/lib/auth/mongoose-adapter";
import { Account } from "@/models/Account";
import { Session } from "@/models/Session";
import { User } from "@/models/User";
import { startMemoryMongo } from "./helpers/mongo";

let mongo: Awaited<ReturnType<typeof startMemoryMongo>>;
let adapter: ReturnType<typeof MongooseAdapter>;

beforeAll(async () => {
  mongo = await startMemoryMongo();
  await Promise.all([User.syncIndexes(), Account.syncIndexes(), Session.syncIndexes()]);
  adapter = MongooseAdapter(mongo.ensureConnected);
});
afterAll(async () => mongo?.stop());
beforeEach(async () => {
  await Promise.all([User.deleteMany({}), Account.deleteMany({}), Session.deleteMany({})]);
});

const newUser = () =>
  adapter.createUser!({
    id: "ignored-by-adapter",
    name: "Ada Lovelace",
    email: "Ada@Example.com",
    emailVerified: null,
    image: "https://lh3.googleusercontent.com/a/x",
  });

describe("MongooseAdapter", () => {
  it("creates and reads users (email normalized to lowercase)", async () => {
    const u = await newUser();
    expect(u.id).toMatch(/^[a-f0-9]{24}$/);
    expect(u.email).toBe("ada@example.com");
    expect(await adapter.getUser!(u.id)).toMatchObject({ name: "Ada Lovelace" });
    expect(await adapter.getUserByEmail!("ADA@example.com")).toMatchObject({ id: u.id });
    expect(await adapter.getUser!("not-an-object-id")).toBeNull();
  });

  it("rejects duplicate emails", async () => {
    await newUser();
    await expect(newUser()).rejects.toThrow(/duplicate key/i);
  });

  it("links an OAuth account and finds the user by it; tokens are not selected by default", async () => {
    const u = await newUser();
    await adapter.linkAccount!({
      userId: u.id,
      type: "oidc",
      provider: "google",
      providerAccountId: "1234567890",
      access_token: "secret-access-token",
      id_token: "secret-id-token",
      token_type: "bearer",
      expires_at: 1_900_000_000,
    });
    const found = await adapter.getUserByAccount!({
      provider: "google",
      providerAccountId: "1234567890",
    });
    expect(found?.id).toBe(u.id);

    const raw = await Account.findOne({ providerAccountId: "1234567890" }).lean();
    expect(raw).not.toHaveProperty("access_token");
    expect(raw).not.toHaveProperty("id_token");
  });

  it("runs a full session lifecycle (create → read → extend → delete)", async () => {
    const u = await newUser();
    const expires = new Date(Date.now() + 60_000);
    await adapter.createSession!({ sessionToken: "tok-1", userId: u.id, expires });

    const got = await adapter.getSessionAndUser!("tok-1");
    expect(got?.user.id).toBe(u.id);
    expect(got?.session.expires.getTime()).toBe(expires.getTime());

    const later = new Date(Date.now() + 3_600_000);
    const updated = await adapter.updateSession!({ sessionToken: "tok-1", expires: later });
    expect(updated?.expires.getTime()).toBe(later.getTime());

    await adapter.deleteSession!("tok-1");
    expect(await adapter.getSessionAndUser!("tok-1")).toBeNull();
  });

  it("ends a session after its absolute lifetime, however recently it was extended", async () => {
    const u = await newUser();
    const expires = new Date(Date.now() + 30 * 86_400_000);
    await adapter.createSession!({ sessionToken: "old", userId: u.id, expires });
    await adapter.createSession!({ sessionToken: "fresh", userId: u.id, expires });
    await Session.collection.updateOne(
      { sessionToken: "old" },
      { $set: { createdAt: new Date(Date.now() - SESSION_MAX_AGE_MS - 60_000) } },
    );
    expect(await adapter.getSessionAndUser!("old")).toBeNull();
    expect(await Session.countDocuments({ sessionToken: "old" })).toBe(0);
    expect((await adapter.getSessionAndUser!("fresh"))?.user.id).toBe(u.id);
  });

  it("returns the username with the user", async () => {
    const u = await newUser();
    expect(u.username).toBeNull();
    await User.updateOne({ email: "ada@example.com" }, { $set: { username: "ada" } });
    expect((await adapter.getUser!(u.id))?.username).toBe("ada");
  });

  it("treats filter objects as literals (no operator injection)", async () => {
    await newUser();
    await adapter.createSession!({
      sessionToken: "tok-2",
      userId: (await adapter.getUserByEmail!("ada@example.com"))!.id,
      expires: new Date(Date.now() + 60_000),
    });
    // A crafted token object must not match every session.
    const injected = { $ne: "x" } as unknown as string;
    await expect(adapter.getSessionAndUser!(injected)).resolves.toBeNull();
  });

  it("deleteUser removes the user with their accounts and sessions", async () => {
    const u = await newUser();
    await adapter.linkAccount!({
      userId: u.id,
      type: "oidc",
      provider: "google",
      providerAccountId: "9",
    });
    await adapter.createSession!({
      sessionToken: "tok-3",
      userId: u.id,
      expires: new Date(Date.now() + 1e5),
    });
    await adapter.deleteUser!(u.id);
    expect(await User.countDocuments()).toBe(0);
    expect(await Account.countDocuments()).toBe(0);
    expect(await Session.countDocuments()).toBe(0);
  });

  it("has a TTL index that expires sessions", async () => {
    const indexes = await Session.collection.indexes();
    expect(indexes.find((i) => i.key.expires === 1)?.expireAfterSeconds).toBe(0);
  });
});
