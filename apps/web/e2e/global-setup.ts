import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { MongoMemoryReplSet } from "mongodb-memory-server";
import { mongo } from "mongoose";
import { startTestRedis } from "../test/helpers/redis";

const { MongoClient } = mongo;

export const STATE_FILE = path.join(__dirname, ".e2e-state.json");
const PORT = 3211;
/**
 * E2E_REALTIME=1: the realtime service (apps/realtime) runs too, and the app uses it for
 * strokes in progress. The build must have been made with REALTIME_URL set to it (the
 * page's CSP names it): `REALTIME_URL=ws://localhost:3299 npm run build`.
 */
export const REALTIME_PORT = 3299;

export default async function globalSetup() {
  const appDir = path.join(__dirname, "..");
  if (!existsSync(path.join(appDir, ".next", "BUILD_ID"))) {
    throw new Error("No production build found. Run `npm run build` first.");
  }
  const rs = await MongoMemoryReplSet.create({
    replSet: { count: 1, storageEngine: "wiredTiger" },
  });
  const uri = rs.getUri();
  const dbName = "drawtogether_e2e";
  // Room collections are never indexed automatically: build them from the reviewed spec,
  // as `npm run db:indexes -- --apply` would.
  const { INDEX_SPEC } = await import("../scripts/index-spec.mjs");
  const client = await MongoClient.connect(uri);
  try {
    const spec = INDEX_SPEC as Record<
      string,
      { key: Record<string, 1 | -1>; options?: Record<string, unknown> }[]
    >;
    for (const coll of ["rooms", "canvasupdates", "canvasdocs", "roomlive", "roompresence"]) {
      await client.db(dbName).createCollection(coll);
      for (const ix of spec[coll])
        await client.db(dbName).collection(coll).createIndex(ix.key, ix.options);
    }
  } finally {
    await client.close();
  }
  // A throw-away local Redis: never a real one, whatever the developer's .env files say.
  const redis = await startTestRedis();
  const base = `http://localhost:${PORT}`;
  let realtime: ChildProcess | null = null;
  const realtimeEnv: Record<string, string> = {};
  if (process.env.E2E_REALTIME === "1") {
    const secret = randomBytes(32).toString("hex");
    realtime = spawn("node", ["src/server.ts"], {
      cwd: path.join(appDir, "..", "realtime"),
      env: {
        PATH: process.env.PATH ?? "",
        NODE_ENV: "production",
        PORT: String(REALTIME_PORT),
        REDIS_URL: redis.url,
        REDIS_PREFIX: "e2e:",
        REALTIME_TICKET_SECRET: secret,
        ALLOWED_ORIGINS: base,
      },
      stdio: ["ignore", "ignore", "inherit"],
    });
    for (let i = 0; i < 60; i++) {
      try {
        if ((await fetch(`http://localhost:${REALTIME_PORT}/healthz`)).ok) break;
      } catch {
        /* not up yet */
      }
      await new Promise((r) => setTimeout(r, 250));
    }
    realtimeEnv.REALTIME_URL = `ws://localhost:${REALTIME_PORT}`;
    realtimeEnv.REALTIME_TICKET_SECRET = secret;
  }
  const server = spawn("npx", ["next", "start", "-p", String(PORT)], {
    cwd: appDir,
    env: {
      ...process.env,
      NODE_ENV: "production",
      MONGODB_URI: uri,
      MONGODB_DB: dbName,
      REDIS_URL: redis.url,
      REDIS_PREFIX: "e2e:",
      AUTH_SECRET: randomBytes(32).toString("base64"),
      AUTH_URL: base,
      // Placeholders: Google is never contacted in these tests (sessions are seeded).
      AUTH_GOOGLE_ID: "e2e-placeholder.apps.googleusercontent.com",
      AUTH_GOOGLE_SECRET: "e2e-placeholder",
      // Placeholders too (never used to sign in), so every provider button shows and the
      // run doesn't depend on keys in the developer's own .env files.
      AUTH_FACEBOOK_ID: "e2e-placeholder",
      AUTH_FACEBOOK_SECRET: "e2e-placeholder",
      AUTH_APPLE_ID: "e2e.placeholder",
      AUTH_APPLE_SECRET: "e2e-placeholder",
      // next start also loads .env: never inherit a deployed realtime destination.
      // Optional E2E_REALTIME below supplies only our throw-away localhost service.
      REALTIME_URL: "",
      REALTIME_TICKET_SECRET: "",
      // Expose developer-only pages (Phase 3 capability probe) to the E2E server only.
      DRAWTOGETHER_DEV_PAGES: "1",
      // Explicit isolated checkpoint regression coverage; production remains default-off.
      CANVAS_CHECKPOINT_ENABLED: "true",
      CANVAS_PRO_CAPACITY_ENABLED: "false",
      ...realtimeEnv,
    },
    stdio: ["ignore", "ignore", "inherit"],
    detached: false,
  });
  for (let i = 0; i < 120; i++) {
    try {
      const r = await fetch(`${base}/api/health`);
      if (r.ok) break;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  writeFileSync(
    STATE_FILE,
    JSON.stringify({ uri, dbName, base, serverPid: server.pid, realtime: !!realtime }),
  );
  (globalThis as Record<string, unknown>).__E2E__ = { rs, server, redis, realtime };
}
