import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { test as base, expect, type Page } from "@playwright/test";
import { mongo } from "mongoose";

type Db = mongo.Db;
type ObjectId = mongo.ObjectId;
const { MongoClient } = mongo;
import { STATE_FILE } from "./global-setup";

type State = { uri: string; dbName: string; base: string };
const state = (): State => JSON.parse(readFileSync(STATE_FILE, "utf8"));

export type Seeded = { id: ObjectId; name: string; cookie: string };

type Fixtures = {
  db: Db;
  /** Creates a user with a valid database session. */
  /**
   * A signed-up user with a session. They have a username (their name in lowercase, without
   * spaces) unless `username: null`: then the "Pick your username" step opens first.
   */
  makeUser: (
    name: string,
    opts?: { projectCount?: number; username?: string | null },
  ) => Promise<Seeded>;
  /** Signs the page's browser context in as `user` (sets the httpOnly session cookie). */
  signIn: (page: Page, user: Seeded) => Promise<void>;
  /** Inserts a project directly (for setup), keeping the owner's counter in sync. */
  seedProject: (owner: Seeded, fields?: Record<string, unknown>) => Promise<ObjectId>;
};

export const test = base.extend<Fixtures>({
  db: async ({}, provide) => {
    const { uri, dbName } = state();
    const client = await MongoClient.connect(uri);
    const db = client.db(dbName);
    await Promise.all(
      [
        "users",
        "sessions",
        "projects",
        "projectopens",
        "rooms",
        "canvasupdates",
        "canvasdocs",
        "roomlive",
        "roompresence",
      ].map((c) => db.collection(c).deleteMany({})),
    );
    await provide(db);
    await client.close();
  },
  makeUser: async ({ db }, provide) => {
    await provide(async (name, opts = {}) => {
      const { insertedId } = await db.collection("users").insertOne({
        name,
        email: `${name.toLowerCase().replace(/\s+/g, ".")}.${randomBytes(3).toString("hex")}@example.com`,
        emailVerified: null,
        image: null,
        ...(opts.username === null
          ? {}
          : { username: opts.username ?? name.toLowerCase().replace(/[^a-z0-9_.]/g, "") }),
        projectCount: opts.projectCount ?? 0,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      const token = randomBytes(32).toString("hex");
      await db.collection("sessions").insertOne({
        sessionToken: token,
        userId: insertedId,
        expires: new Date(Date.now() + 86400e3),
      });
      return { id: insertedId, name, cookie: token };
    });
  },
  signIn: async ({}, provide) => {
    await provide(async (page, user) => {
      await page.context().addCookies([
        {
          name: "authjs.session-token",
          value: user.cookie,
          url: state().base,
          httpOnly: true,
          sameSite: "Lax",
        },
      ]);
    });
  },
  seedProject: async ({ db }, provide) => {
    let n = 0;
    await provide(async (owner, fields = {}) => {
      const now = new Date(Date.now() - 60_000 * ++n);
      const { insertedId } = await db.collection("projects").insertOne({
        ownerId: owner.id,
        name: `Seed ${n}`,
        description: "",
        canvasWidth: 1920,
        canvasHeight: 1080,
        backgroundColor: "#ffffff",
        backgroundTransparent: false,
        thumbnailFileId: null,
        collaborators: [],
        permissions: { linkAccess: "none", collaboratorsCanDuplicate: true },
        lastEditedBy: owner.id,
        deletedAt: null,
        createdAt: now,
        updatedAt: now,
        ...fields,
      });
      if (!fields.deletedAt) {
        await db.collection("users").updateOne({ _id: owner.id }, { $inc: { projectCount: 1 } });
      }
      // The owner "opened" it at creation, as the app records for new canvases.
      await db
        .collection("projectopens")
        .insertOne({ userId: owner.id, projectId: insertedId, openedAt: now });
      return insertedId;
    });
  },
});

export { expect };
