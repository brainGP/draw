import { describe, expect, it } from "vitest";
import type { Model } from "mongoose";
import { Account } from "@/models/Account";
import { Project } from "@/models/Project";
import { ProjectOpen } from "@/models/ProjectOpen";
import { Session } from "@/models/Session";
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
    return { key: key as Record<string, unknown>, options: o };
  });
}

const norm = (specs: Spec[]) =>
  specs.map((s) => JSON.stringify({ key: s.key, options: s.options ?? {} })).sort();

describe("scripts/index-spec.mjs", () => {
  const models = [User, Account, Session, Project, ProjectOpen] as unknown as Model<never>[];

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
