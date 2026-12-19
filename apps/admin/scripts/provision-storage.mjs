#!/usr/bin/env node
/**
 * Provisions the admin audit and financial-intent storage in ONE database (MONGODB_DB).
 * Run by a database operator with DDL rights, never by the admin deployment itself.
 *
 *   npm run db:provision -w @drawtogether/admin              # dry run: reports only
 *   npm run db:provision -w @drawtogether/admin -- --apply   # creates what is missing
 *   ... -- --apply --audit-only     # skip adminpaymentoperations (financial actions stay off)
 *
 * Safety:
 *  - Only creates collections and indexes. Never drops, rebuilds or edits anything.
 *  - Refuses the database named "draw" (production) unless `--allow-db=draw` is passed too.
 *  - An index that exists with different options is reported, not changed (exit code 3).
 *  - Never prints the connection string.
 */
import mongoose from "mongoose";
import { ADMIN_STORAGE_SPEC } from "./storage-spec.mjs";

const PROTECTED = new Set(["draw"]);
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

const wanted = Object.entries(ADMIN_STORAGE_SPEC).filter(
  ([name]) => !(args.has("--audit-only") && name === "adminpaymentoperations"),
);
const sameKey = (a, b) => JSON.stringify(a) === JSON.stringify(b);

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
  const existing = new Set(
    (await conn.db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name),
  );
  let created = 0;
  let conflicts = 0;
  for (const [name, specs] of wanted) {
    if (existing.has(name)) console.log(`  ok        collection ${name}`);
    else if (!apply) console.log(`  missing   collection ${name}`);
    else {
      await conn.db.createCollection(name);
      created++;
      console.log(`  created   collection ${name}`);
    }
    const indexes = existing.has(name) ? await conn.db.collection(name).indexes() : [];
    for (const { key, options = {} } of specs) {
      const label = `${name} ${JSON.stringify(key)}`;
      const found = indexes.find((i) => sameKey(i.key, key));
      if (found && Boolean(found.unique) === Boolean(options.unique))
        console.log(`  ok        ${label}`);
      else if (found) {
        conflicts++;
        console.log(`  CONFLICT  ${label}: exists with different options (left unchanged)`);
      } else if (!apply) console.log(`  missing   ${label}`);
      else {
        await conn.db.collection(name).createIndex(key, options);
        created++;
        console.log(`  created   ${label}`);
      }
    }
  }
  console.log(
    apply ? `Done: ${created} created, ${conflicts} conflicts.` : "Dry run: nothing changed.",
  );
  if (conflicts) process.exitCode = 3;
} catch (err) {
  const msg = String(err?.message ?? err).replace(/mongodb(\+srv)?:\/\/\S+/g, "<uri>");
  console.error(`FAILED: ${err?.name ?? "Error"}: ${msg}`);
  process.exitCode = 1;
} finally {
  await conn?.close();
}
