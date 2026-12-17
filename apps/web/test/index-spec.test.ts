import { describe, expect, it } from "vitest";
import type { Model } from "mongoose";
import { Account } from "@/models/Account";
import { CanvasDoc } from "@/models/CanvasDoc";
import { CanvasUpdate } from "@/models/CanvasUpdate";
import { Room } from "@/models/Room";
import { RoomLive, ROOM_LIVE_TTL_SECONDS } from "@/models/RoomLive";
import { RoomPresence, ROOM_PRESENCE_TTL_SECONDS } from "@/models/RoomPresence";
import { Project } from "@/models/Project";
import { ProjectOpen } from "@/models/ProjectOpen";
import { Session } from "@/models/Session";
import { Subscription } from "@/models/Subscription";
import { Reminder } from "@/models/Reminder";
import { Job } from "@/models/Job";
import { User } from "@/models/User";
import { INDEX_SPEC as SPEC } from "../scripts/index-spec.mjs";

type Spec = { key: Record<string, unknown>; options?: Record<string, unknown> };
const INDEX_SPEC = SPEC as Record<string, Spec[]>;

/** Indexes as Mongoose would build them: schema.indexes() plus the collection name. */
function declared(model: Model<never>) {
  return model.schema.indexes().map(([key, options]) => {
    const o: Record<string, unknown> = {};
    if (options?.unique) o.unique = true;
    if (options?.expireAfterSeconds !== undefined)
      o.expireAfterSeconds = options.expireAfterSeconds;
    if (options?.collation) o.collation = options.collation;
    if (options?.partialFilterExpression)
      o.partialFilterExpression = options.partialFilterExpression;
    if (options?.name) o.name = options.name;
    return { key: key as Record<string, unknown>, options: o };
  });
}

const norm = (specs: Spec[]) =>
  specs.map((s) => JSON.stringify({ key: s.key, options: s.options ?? {} })).sort();

describe("scripts/index-spec.mjs", () => {
  const models = [
    User,
    Account,
    Session,
    Project,
    ProjectOpen,
    Room,
    CanvasDoc,
    CanvasUpdate,
    RoomLive,
    RoomPresence,
    Reminder,
    Job,
    Subscription,
  ] as unknown as Model<never>[];

  it("covers exactly the models' collections", () => {
    expect(Object.keys(INDEX_SPEC).sort()).toEqual(
      models.map((m) => m.collection.collectionName).sort(),
    );
  });

  for (const m of models) {
    it(`matches the indexes declared by ${m.modelName}`, () => {
      expect(norm(INDEX_SPEC[m.collection.collectionName])).toEqual(norm(declared(m)));
    });
  }
});

describe("users", () => {
  it("indexes usernames uniquely, only where set, and never automatically", () => {
    const spec = INDEX_SPEC.users.find((s) => "username" in s.key);
    expect(spec?.options).toMatchObject({
      unique: true,
      partialFilterExpression: { username: { $type: "string" } },
    });
    expect((User as unknown as Model<never>).schema.get("autoIndex")).toBe(false);
  });
});

describe("subscriptions", () => {
  it("keeps a provider's subscription id unique, only where set, and is never indexed automatically", () => {
    const spec = INDEX_SPEC.subscriptions.find((s) => "externalId" in s.key);
    expect(spec?.options).toMatchObject({
      unique: true,
      partialFilterExpression: { provider: { $type: "string" }, externalId: { $type: "string" } },
    });
    expect((Subscription as unknown as Model<never>).schema.get("autoIndex")).toBe(false);
  });
});

describe("room collections", () => {
  it("keep TTLs in step with the models and are never indexed automatically", () => {
    const ttl = (c: string) =>
      INDEX_SPEC[c].find((s) => s.options?.expireAfterSeconds !== undefined)?.options
        ?.expireAfterSeconds;
    expect(ttl("roomlive")).toBe(ROOM_LIVE_TTL_SECONDS);
    expect(ttl("roompresence")).toBe(ROOM_PRESENCE_TTL_SECONDS);
    // Index builds on these go through `npm run db:indexes` only (never on a production
    // database by accident from a dev server).
    for (const m of [Room, CanvasUpdate, RoomLive, RoomPresence] as unknown as Model<never>[]) {
      expect(m.schema.get("autoIndex")).toBe(false);
      expect(m.schema.get("autoCreate")).toBe(false);
    }
  });
});
