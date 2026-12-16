import { AsyncLocalStorage } from "node:async_hooks";
import type { Schema } from "mongoose";

/**
 * Runtime guard for stored canvas state (`canvasdocs`, `canvasupdates`): every write must
 * run inside a function of lib/sync/canvas-store.ts, which opens a write context naming the
 * function and its category. The models install Mongoose hooks that throw for any write
 * outside such a context. Raw driver writes skip Mongoose hooks; those are caught by the
 * lint rules (eslint.config.mjs) and by command monitoring in tests (test/helpers/replset.ts).
 *
 * Only canvas-store.ts, the two models and tests may import this module (lint rule).
 */
export type CanvasWriteCategory =
  /** May add layers: checked against the owner's limit before writing. */
  | "gated"
  /** Server-made content with a fixed layer count (a room canvas's first state: 1 layer). */
  | "fixed"
  /** Rewrites what is stored without ever adding a layer (checked at runtime). */
  | "non-increasing"
  /** Changes metadata only, never the canvas bytes. */
  | "metadata"
  | "delete"
  /** Test fixtures only; refused outside Vitest. */
  | "test-fixture";

export type CanvasWriteContext = { category: CanvasWriteCategory; fn: string };

/*
 * One context store per process, not per module copy: Next.js bundles each route on its own,
 * so this module can exist several times in one server, while Mongoose caches the compiled
 * models (and the hooks, which read this store) process-wide. Separate stores would make a
 * model compiled in one bundle refuse the canvas store's writes from another.
 */
const shared = globalThis as typeof globalThis & {
  __dtCanvasWriteContext?: AsyncLocalStorage<CanvasWriteContext>;
};
const context = (shared.__dtCanvasWriteContext ??= new AsyncLocalStorage<CanvasWriteContext>());

export function currentCanvasWrite(): CanvasWriteContext | undefined {
  return context.getStore();
}

/**
 * Runs `body` in a write context. The body is awaited inside the context: a Mongoose query
 * only runs when awaited, so returning one unawaited would run it outside.
 */
export async function runCanvasWrite<T>(
  category: CanvasWriteCategory,
  fn: string,
  body: () => T | PromiseLike<T>,
): Promise<Awaited<T>> {
  if (category === "test-fixture" && process.env.VITEST !== "true") {
    throw new Error("Canvas test fixtures can only be written in tests");
  }
  return context.run({ category, fn }, async (): Promise<Awaited<T>> => await body());
}

export class CanvasWriteOutsideStoreError extends Error {
  constructor(collection: string, op: string) {
    super(`${collection}: ${op} outside lib/sync/canvas-store.ts`);
    this.name = "CanvasWriteOutsideStoreError";
  }
}

const QUERY_WRITES = [
  "updateOne",
  "updateMany",
  "replaceOne",
  "deleteOne",
  "deleteMany",
  "findOneAndUpdate",
  "findOneAndReplace",
  "findOneAndDelete",
] as const;

/** Installs the guard on a canvas model's schema. Call before compiling the model. */
export function guardCanvasWrites(schema: Schema, collection: string) {
  const check = (op: string) => () => {
    if (!context.getStore()) throw new CanvasWriteOutsideStoreError(collection, op);
  };
  // Document writes: save (also Model.create), doc.updateOne, doc.deleteOne.
  schema.pre("save", check("save"));
  schema.pre(["updateOne", "deleteOne"], { document: true, query: false }, check("document write"));
  // Query writes (findByIdAndUpdate and friends go through findOneAnd*).
  for (const op of QUERY_WRITES) schema.pre(op, { document: false, query: true }, check(op));
  // Model writes.
  schema.pre("insertMany", check("insertMany"));
  schema.pre("bulkWrite", check("bulkWrite"));
  // Aggregations that write ($out, $merge).
  schema.pre("aggregate", function () {
    const writes = this.pipeline().some((s) => "$out" in s || "$merge" in s);
    if (writes && !context.getStore()) {
      throw new CanvasWriteOutsideStoreError(collection, "aggregate $out/$merge");
    }
  });
}
