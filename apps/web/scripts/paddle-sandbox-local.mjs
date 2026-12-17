/** Manual sandbox harness: fresh local databases + seeded sessions; no developer DB/OAuth. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { sandboxSettings } from "./paddle-sandbox-check.mjs";

const app = fileURLToPath(new URL("..", import.meta.url));
const root = fileURLToPath(new URL("../../..", import.meta.url));
const base = "http://localhost:3212";
const control = "http://127.0.0.1:3213";
const names = ["monthly", "yearly", "concurrent", "deletion", "pastdue"];
let rs, redis, client, server, browser, panel;
let closing;
async function close() {
  if (closing) return closing;
  closing = (async () => {
    panel?.close();
    await browser?.close().catch(() => {});
    if (server && server.exitCode === null) {
      server.kill("SIGTERM");
      await new Promise((r) => {
        server.once("exit", r);
        setTimeout(r, 5_000).unref();
      });
    }
    if (server && server.exitCode === null) server.kill("SIGKILL");
    await client?.close();
    await redis?.dispose();
    await rs?.stop();
  })();
  return closing;
}
async function main() {
  if (process.argv[2] === "--help") {
    console.log(
      "Manual sandbox only: node --experimental-strip-types apps/web/scripts/paddle-sandbox-local.mjs --serve",
    );
    return;
  }
  if (process.argv.length !== 3 || process.argv[2] !== "--serve")
    throw new Error("Expected --serve");
  // Validate before importing/starting any DB, Redis, server or browser. No env fallback.
  const env = sandboxSettings(readFileSync(new URL("../.env.local", import.meta.url), "utf8"));
  const paddle = Object.fromEntries(
    Object.entries(env).filter(([key]) => key.startsWith("PADDLE_")),
  );
  const [{ MongoMemoryReplSet }, { mongo }, { chromium }, { startTestRedis }, { INDEX_SPEC }] =
    await Promise.all([
      import("mongodb-memory-server"),
      import("mongoose"),
      import("@playwright/test"),
      import("../test/helpers/redis.ts"),
      import("./index-spec.mjs"),
    ]);
  rs = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: "wiredTiger" } });
  redis = await startTestRedis();
  const uri = rs.getUri();
  const dbName = `drawtogether_paddle_sandbox_${randomBytes(6).toString("hex")}`;
  client = await mongo.MongoClient.connect(uri);
  const db = client.db(dbName);
  for (const [collection, indexes] of Object.entries(INDEX_SPEC)) {
    await db.createCollection(collection);
    for (const ix of indexes) await db.collection(collection).createIndex(ix.key, ix.options);
  }
  const users = [];
  for (const name of names) {
    const { insertedId } = await db.collection("users").insertOne({
      name: `Sandbox ${name}`,
      email: `${name}@example.com`,
      username: `sandbox_${name}`,
      emailVerified: null,
      image: null,
      projectCount: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const token = randomBytes(32).toString("hex");
    await db.collection("sessions").insertOne({
      sessionToken: token,
      userId: insertedId,
      expires: new Date(Date.now() + 86_400_000),
    });
    users.push({ name, id: insertedId, token });
  }
  const cronSecret = randomBytes(32).toString("hex");
  server = spawn(
    process.execPath,
    [root + "/node_modules/next/dist/bin/next", "dev", "--hostname", "127.0.0.1", "--port", "3212"],
    {
      cwd: app,
      stdio: ["ignore", "ignore", "ignore"],
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        NODE_ENV: "development",
        NEXT_TELEMETRY_DISABLED: "1",
        DRAWTOGETHER_DEV_DIST_DIR: ".next/paddle-sandbox",
        MONGODB_URI: uri,
        MONGODB_DB: dbName,
        REDIS_URL: redis.url,
        REDIS_PREFIX: "sandbox-local:",
        AUTH_SECRET: randomBytes(32).toString("hex"),
        AUTH_URL: base,
        VERCEL: "",
        VERCEL_URL: "",
        VERCEL_PROJECT_PRODUCTION_URL: "",
        AUTH_GOOGLE_ID: "",
        AUTH_GOOGLE_SECRET: "",
        AUTH_FACEBOOK_ID: "",
        AUTH_FACEBOOK_SECRET: "",
        AUTH_APPLE_ID: "",
        AUTH_APPLE_SECRET: "",
        REALTIME_URL: "",
        REALTIME_TICKET_SECRET: "",
        CRON_SECRET: cronSecret,
        ...paddle,
      },
    },
  );
  let ready = false;
  for (let attempt = 0; attempt < 120; attempt++) {
    if (server.exitCode !== null) throw new Error("Local server exited");
    try {
      if ((await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(1_000) })).ok) {
        ready = true;
        break;
      }
    } catch {
      /* wait for startup */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  if (!ready) throw new Error("Local server unavailable");
  panel = createServer(async (req, res) => {
    try {
      res.setHeader("Cache-Control", "no-store");
      if (req.headers.host !== "127.0.0.1:3213") {
        res.statusCode = 403;
        res.end();
        return;
      }
      if (req.method === "GET" && req.url === "/status") {
        const status = [];
        for (const user of users) {
          const account = await db.collection("users").findOne({ _id: user.id });
          const subscriptions = await db
            .collection("subscriptions")
            .find(
              { userId: user.id },
              {
                projection: {
                  _id: 0,
                  externalId: 1,
                  status: 1,
                  endsAt: 1,
                  providerCancellationPending: 1,
                  providerCanceledAt: 1,
                },
              },
            )
            .toArray();
          status.push({
            account: user.name,
            userId: String(user.id),
            exists: !!account,
            billing: account?.billing ?? null,
            pendingCheckout: !!account?.billingCheckout,
            subscriptions,
          });
        }
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify(status, null, 2));
      } else if (
        req.method === "POST" &&
        req.url === "/maintenance" &&
        (!req.headers.origin || req.headers.origin === control)
      ) {
        const result = await fetch(`${base}/api/cron/maintenance`, {
          headers: { Authorization: `Bearer ${cronSecret}` },
          signal: AbortSignal.timeout(300_000),
        });
        res.statusCode = result.status;
        res.setHeader("Content-Type", "application/json");
        res.end(await result.text());
      } else {
        res.statusCode = 404;
        res.end();
      }
    } catch {
      res.statusCode = 500;
      res.end("Local harness request failed");
    }
  });
  await new Promise((resolve, reject) => {
    panel.once("error", reject);
    panel.listen(3213, "127.0.0.1", resolve);
  });
  browser = await chromium.launch({ headless: false });
  for (const user of users) {
    const context = await browser.newContext();
    // No live billing, even if a checkout redirects unexpectedly. The server also pins sandbox.
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (["api.paddle.com", "checkout.paddle.com", "buy.paddle.com"].includes(url.hostname))
        return route.abort();
      return route.continue();
    });
    await context.addCookies([
      {
        name: "authjs.session-token",
        value: user.token,
        url: base,
        httpOnly: true,
        sameSite: "Lax",
      },
    ]);
    const page = await context.newPage();
    await page.goto(`${base}/settings/plan`);
  }
  console.log(`Sandbox fixture browsers ready at ${base}; read-only status: ${control}/status`);
  console.log(
    "Five isolated accounts: monthly, yearly, concurrent, deletion, pastdue. No secret/cookie output.",
  );
  console.log(
    "Cancel all sandbox subscriptions and record evidence before Ctrl-C; the fresh local DB is temporary.",
  );
  process.once("SIGINT", () => {
    void close();
  });
  process.once("SIGTERM", () => {
    void close();
  });
  await new Promise((resolve) => browser.once("disconnected", resolve));
}
main()
  .catch(() => {
    console.error(
      "BLOCKED: sandbox harness could not start. Check .env.local sandbox settings, local binaries and ports 3212/3213. No values printed.",
    );
    process.exitCode = 1;
  })
  .finally(close);
