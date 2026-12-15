#!/usr/bin/env node
/**
 * Creates the app's indexes in ONE database: the one named by MONGODB_DB.
 *
 *   npm run db:indexes                 # dry run: lists what exists and what would be created
 *   npm run db:indexes -- --apply      # creates the missing indexes
 *
 * Safety:
 *  - Only creates indexes. It never drops, rebuilds or modifies indexes or documents.
 *  - Refuses the database named "draw" (production) unless `--allow-db=draw` is passed too.
 *  - An index that exists with different options is reported, not changed.
 *  - Never prints the connection string.
 *  - A TTL index starts deleting as soon as it exists. On collections that hold things people
 *    keep (rooms), it is not created while any document would be deleted right away: run
 *    `npm run db:rooms:reset-expiry -- --apply` first. `--allow-ttl-backlog` overrides.
 */
import mongoose from "mongoose";
import { INDEX_SPEC } from "./index-spec.mjs";

const PROTECTED = new Set(["draw"]);
/** TTL indexes on these collections must not delete anything the moment they are created. */
const GUARDED_TTL = new Set(["rooms"]);
const args = new Set(process.argv.slice(2));
const apply = args.has("--apply");
const uri = process.env.MONGODB_URI;
const dbName = process.env.MONGODB_DB;

if (!uri || !dbName) {
  console.error("MONGODB_URI and MONGODB_DB must both be set.");
  process.exit(1);
}
if (PROTECTED.has(dbName) && !args.has(`--allow-db=${dbName}`)) {
  console.error(
    `Refusing to touch database "${dbName}" (protected). Pass --allow-db=${dbName} if you really mean it.`,
  );
  process.exit(2);
}

const sameKey = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const optionsDiffer = (existing, options = {}) =>
  Boolean(existing.unique) !== Boolean(options.unique) ||
  existing.expireAfterSeconds !== options.expireAfterSeconds ||
  JSON.stringify(existing.partialFilterExpression ?? null) !==
    JSON.stringify(options.partialFilterExpression ?? null) ||
  JSON.stringify(existing.collation ? pick(existing.collation) : null) !==
    JSON.stringify(options.collation ? pick(options.collation) : null);
const pick = (c) => ({ locale: c.locale, strength: c.strength });

console.log(`Database "${dbName}" (${apply ? "APPLY" : "dry run"})`);
let conn;
try {
  conn = await mongoose
    .createConnection(uri, {
      dbName,
      autoIndex: false,
      autoCreate: false,
      serverSelectionTimeoutMS: 10_000,
    })
    .asPromise();
  const existingCollections = new Set(
    (await conn.db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name),
  );
  let created = 0;
  let conflicts = 0;
  let blocked = 0;
  /** Documents a new TTL index would delete at once (0 when the guard doesn't apply). */
  const ttlBacklog = async (name, coll, key, options = {}) => {
    if (options.expireAfterSeconds === undefined || !GUARDED_TTL.has(name)) return 0;
    if (!existingCollections.has(name)) return 0;
    const field = Object.keys(key)[0];
    return coll.countDocuments({
      [field]: { $lte: new Date(Date.now() - options.expireAfterSeconds * 1000) },
    });
  };
  for (const [name, specs] of Object.entries(INDEX_SPEC)) {
    const coll = conn.db.collection(name);
    const existing = existingCollections.has(name) ? await coll.indexes() : [];
    for (const { key, options } of specs) {
      const found = existing.find((i) => sameKey(i.key, key));
      const label = `${name} ${JSON.stringify(key)}`;
      if (found && !optionsDiffer(found, options)) {
        console.log(`  ok        ${label}`);
      } else if (found) {
        conflicts++;
        console.log(`  CONFLICT  ${label}: exists with different options (left unchanged)`);
      } else {
        const backlog = await ttlBacklog(name, coll, key, options);
        const warn = backlog
          ? `: ${backlog} documents are past their time and would be deleted at once`
          : "";
        if (!apply) {
          console.log(`  missing   ${label}${warn}`);
        } else if (backlog && !args.has("--allow-ttl-backlog")) {
          blocked++;
          console.log(
            `  BLOCKED   ${label}${warn}. Run npm run db:rooms:reset-expiry first (left unchanged)`,
          );
        } else {
          await coll.createIndex(key, { ...options, background: true });
          created++;
          console.log(`  created   ${label}`);
        }
      }
    }
  }
  console.log(
    apply
      ? `Done: ${created} created, ${conflicts} conflicts, ${blocked} blocked.`
      : "Dry run: nothing changed.",
  );
  if (conflicts) process.exitCode = 3;
  if (blocked) process.exitCode = 4;
} catch (err) {
  const msg = String(err?.message ?? err).replace(/mongodb(\+srv)?:\/\/\S+/g, "<uri>");
  console.error(`FAILED: ${err?.name ?? "Error"}: ${msg}`);
  process.exitCode = 1;
} finally {
  await conn?.close();
}
