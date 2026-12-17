#!/usr/bin/env node
/**
 * End-to-end auth smoke test against the PRODUCTION build (`next build` first).
 *
 * - Starts a throwaway in-memory MongoDB (never touches Atlas or your .env.local).
 * - Starts `next start` on a free port with placeholder (non-functional) Google
 *   credentials. They're only used to check that the OAuth redirect is built correctly;
 *   Google itself is never contacted.
 * - Verifies: health/DB, protected-route redirects, OAuth initiation (PKCE/state),
 *   session cookie auth, session persistence, sign-out (session row deleted),
 *   expired-session rejection, callback error handling.
 *
 * The final step of a real Google sign-in (consent screen) can't be automated without
 * real credentials and a Google account; a session row is inserted directly instead,
 * which is exactly what the adapter writes after a successful callback.
 *
 * Usage: npm run build && node scripts/smoke-auth.mjs
 */
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { MongoMemoryServer } from "mongodb-memory-server";
import mongoose from "mongoose";

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
};

const freePort = () =>
  new Promise((resolve) => {
    const s = createServer().listen(0, () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

const mongo = await MongoMemoryServer.create();
const port = await freePort();
const base = `http://localhost:${port}`;
const env = {
  ...process.env,
  NODE_ENV: "production",
  PORT: String(port),
  MONGODB_URI: mongo.getUri(),
  MONGODB_DB: "drawtogether_smoke",
  AUTH_SECRET: randomBytes(32).toString("base64"),
  AUTH_URL: base,
  AUTH_GOOGLE_ID: "smoke-test-client-id.apps.googleusercontent.com", // placeholder, not a real client
  AUTH_GOOGLE_SECRET: "smoke-test-placeholder",
};

// Run `next start` in apps/web no matter where this script is invoked from.
const appDir = fileURLToPath(new URL("..", import.meta.url));
const server = spawn("npx", ["next", "start", "-p", String(port)], {
  cwd: appDir,
  env,
  stdio: ["ignore", "pipe", "pipe"],
});
let serverLog = "";
server.stdout.on("data", (d) => (serverLog += d));
server.stderr.on("data", (d) => (serverLog += d));

const cleanup = async () => {
  server.kill("SIGTERM");
  await mongoose.disconnect().catch(() => {});
  await mongo.stop();
};

try {
  // Wait for the server.
  for (let i = 0; i < 60; i++) {
    try {
      await fetch(`${base}/api/health`);
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 500));
    }
  }

  const get = (path, cookie) =>
    fetch(base + path, { redirect: "manual", headers: cookie ? { cookie } : {} });

  // 1. Health + DB connection
  {
    const res = await get("/api/health");
    const body = await res.json();
    check(
      "GET /api/health reports database up",
      res.status === 200 && body.db === "up",
      `${body.dbMs}ms`,
    );
  }

  // 2. Protected routes when signed out
  for (const path of ["/canvas", "/settings", "/canvas/abc"]) {
    const res = await get(path);
    const loc = res.headers.get("location") ?? "";
    check(
      `signed-out ${path} → /login`,
      res.status === 307 && loc.includes(`/login?callbackUrl=${encodeURIComponent(path)}`),
    );
  }
  {
    const res = await get("/api/me");
    check(
      "signed-out GET /api/me → 401 JSON error",
      res.status === 401 && (await res.json()).error?.code === "UNAUTHORIZED",
    );
  }
  {
    const res = await get("/");
    check(
      "landing page renders",
      res.status === 200 && (await res.text()).includes("CanvasTogether"),
    );
  }
  {
    const res = await get("/login?callbackUrl=%2Fcanvas");
    check(
      "login page renders",
      res.status === 200 && (await res.text()).includes("Continue with Google"),
    );
  }

  // 3. OAuth initiation (Auth.js → Google authorize URL)
  {
    const csrfRes = await get("/api/auth/csrf");
    const { csrfToken } = await csrfRes.json();
    const csrfCookie = csrfRes.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");
    const res = await fetch(`${base}/api/auth/signin/google`, {
      method: "POST",
      redirect: "manual",
      headers: { "content-type": "application/x-www-form-urlencoded", cookie: csrfCookie },
      body: new URLSearchParams({ csrfToken, callbackUrl: "/canvas" }),
    });
    const loc = new URL(res.headers.get("location") ?? "http://x");
    const setCookies = res.headers.getSetCookie();
    check(
      "sign-in redirects to Google with client_id, PKCE and state",
      res.status === 302 &&
        loc.host === "accounts.google.com" &&
        loc.searchParams.get("client_id") === env.AUTH_GOOGLE_ID &&
        loc.searchParams.get("redirect_uri") === `${base}/api/auth/callback/google` &&
        loc.searchParams.get("code_challenge_method") === "S256",
      loc.host,
    );
    check(
      "OAuth state/PKCE cookies are httpOnly + SameSite=Lax",
      setCookies.length > 0 &&
        setCookies.every((c) => /HttpOnly/i.test(c) && /SameSite=Lax/i.test(c)),
    );
  }

  // 4. Callback error handling (forged callback without state cookies)
  {
    const res = await get("/api/auth/callback/google?code=forged&state=forged");
    const loc = res.headers.get("location") ?? "";
    check(
      "forged OAuth callback is rejected → /login?error=…",
      res.status === 302 && /\/login\?error=/.test(loc),
      loc,
    );
  }

  // 5. Simulate the state after a successful Google callback.
  await mongoose.connect(mongo.getUri(), { dbName: env.MONGODB_DB });
  const db = mongoose.connection.db;
  const { insertedId: userId } = await db.collection("users").insertOne({
    name: "Ada Lovelace",
    email: "ada@example.com",
    emailVerified: null,
    image: null,
    projectCount: 0,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  const token = randomBytes(32).toString("hex");
  await db.collection("sessions").insertOne({
    sessionToken: token,
    userId,
    expires: new Date(Date.now() + 30 * 86400e3),
  });
  const cookie = `authjs.session-token=${token}`;

  {
    const res = await get("/api/me", cookie);
    const body = await res.json();
    check(
      "GET /api/me with session cookie → user",
      res.status === 200 && body.user?.email === "ada@example.com",
    );
  }
  {
    const res = await get("/canvas", cookie);
    const html = await res.text();
    check(
      "the canvases page renders for a signed-in user",
      res.status === 200 && html.includes("Welcome back, Ada"),
    );
  }
  {
    const res = await get("/settings", cookie);
    const html = await res.text();
    const ok =
      res.status === 200 && html.includes("ada@example.com") && html.includes("Active sessions");
    if (!ok) console.log(res.status, html.replace(/<script[\s\S]*?<\/script>/g, "").slice(-2500));
    check("profile page shows user + session count", ok);
  }
  {
    const r1 = await get("/api/me", cookie);
    const r2 = await get("/api/me", cookie);
    check("session persists across requests", r1.status === 200 && r2.status === 200);
  }
  {
    const res = await get("/login", cookie);
    const html = await res.text();
    check(
      "signed-in visit to /login redirects to the canvases page",
      /\/canvas/.test(res.headers.get("location") ?? "") || html.includes("/canvas"),
    );
  }

  // 6. Sign out via Auth.js (same code path as the sign-out server action)
  {
    const csrfRes = await get("/api/auth/csrf", cookie);
    const { csrfToken } = await csrfRes.json();
    const csrfCookie = csrfRes.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");
    const res = await fetch(`${base}/api/auth/signout`, {
      method: "POST",
      redirect: "manual",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        cookie: `${cookie}; ${csrfCookie}`,
      },
      body: new URLSearchParams({ csrfToken, callbackUrl: "/" }),
    });
    const cleared = res.headers
      .getSetCookie()
      .some(
        (c) =>
          c.startsWith("authjs.session-token=;") ||
          /authjs\.session-token=.*(Max-Age=0|Expires=Thu, 01 Jan 1970)/i.test(c),
      );
    const remaining = await db.collection("sessions").countDocuments({ sessionToken: token });
    check(
      "sign-out deletes the session row and clears the cookie",
      res.status === 302 && remaining === 0 && cleared,
    );
    const me = await get("/api/me", cookie);
    check("old cookie no longer authenticates after sign-out", me.status === 401);
    const home = await get("/canvas", cookie);
    const html = await home.text();
    check(
      "protected page with a revoked cookie redirects to /login",
      html.includes("/login?callbackUrl=") ||
        (home.headers.get("location") ?? "").includes("/login"),
    );
  }

  // 6b. UI server actions on /settings, submitted exactly as the rendered HTML form does
  //     (progressive-enhancement POST with the $ACTION_ID field; same code path as the button).
  {
    const sessions = db.collection("sessions");
    const newSession = async (uid) => {
      const t = randomBytes(32).toString("hex");
      await sessions.insertOne({
        sessionToken: t,
        userId: uid,
        expires: new Date(Date.now() + 30 * 86400e3),
      });
      return `authjs.session-token=${t}`;
    };
    const { insertedId: bobId } = await db.collection("users").insertOne({
      name: "Bob",
      email: "bob@example.com",
      projectCount: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const bob = await newSession(bobId);

    /** The server-action field of the /settings form whose button text is exactly `label`. */
    const findActionField = async (cookie, label) => {
      const html = await (await get("/settings", cookie)).text();
      const form = [...html.matchAll(/<form[\s\S]*?<\/form>/g)]
        .map((m) => m[0])
        .find((f) => f.includes(`>${label}</button>`));
      const field = form?.match(/name="(\$ACTION_ID_[^"]+)"/)?.[1];
      if (!field) throw new Error(`form "${label}" not found on /settings`);
      return field;
    };
    /** Submits that form as the browser would, from `origin` (same-origin by default). */
    const submitSettingsForm = async (cookie, label, origin = base) => {
      const body = new FormData();
      body.set(await findActionField(cookie, label), "");
      return fetch(`${base}/settings`, {
        method: "POST",
        redirect: "manual",
        headers: { cookie, origin },
        body,
      });
    };
    const clearsCookie = (res) =>
      res.headers
        .getSetCookie()
        .some((c) =>
          /^authjs\.session-token=;|authjs\.session-token=[^;]*;.*(Max-Age=0|Expires=Thu, 01 Jan 1970)/i.test(
            c,
          ),
        );

    // "Sign out" (this device only)
    const deviceA = await newSession(userId);
    const deviceB = await newSession(userId);
    {
      const res = await submitSettingsForm(deviceA, "Sign out");
      const a = await get("/api/me", deviceA);
      const b = await get("/api/me", deviceB);
      check(
        'settings "Sign out" ends only this device\'s session',
        res.status >= 300 &&
          res.status < 400 &&
          clearsCookie(res) &&
          a.status === 401 &&
          b.status === 200,
        `status ${res.status}`,
      );
    }

    // "Sign out everywhere" (all of this user's devices, nobody else's)
    const deviceC = await newSession(userId);
    const deviceD = await newSession(userId);
    {
      const before = await sessions.countDocuments({ userId });
      const res = await submitSettingsForm(deviceC, "Sign out everywhere");
      const after = await sessions.countDocuments({ userId });
      const loc = res.headers.get("location") ?? "";
      check(
        '"Sign out everywhere" deletes every session of the user and clears the cookie',
        res.status >= 300 && res.status < 400 && clearsCookie(res) && before >= 3 && after === 0,
        `status ${res.status}, sessions ${before} → ${after}, → ${loc || "(no location)"}`,
      );
      const results = await Promise.all([deviceB, deviceC, deviceD].map((c) => get("/api/me", c)));
      check(
        "every other device is signed out after sign-out-everywhere",
        results.every((r) => r.status === 401),
      );
      const bobMe = await get("/api/me", bob);
      check("another user's session is untouched", bobMe.status === 200);
    }

    // Cross-site submission of the server action is refused (Next.js Origin check).
    {
      const victim = await newSession(userId);
      const victimSecond = await newSession(userId);
      const res = await submitSettingsForm(
        victim,
        "Sign out everywhere",
        "https://evil.example",
      ).catch(() => null);
      const [still, stillSecond] = await Promise.all([
        get("/api/me", victim),
        get("/api/me", victimSecond),
      ]);
      check(
        "cross-site POST of sign-out-everywhere is rejected",
        still.status === 200 && stillSecond.status === 200 && (res === null || res.status >= 400),
        res ? `status ${res.status}` : "connection refused",
      );
    }
  }

  // 7. Expired sessions are rejected
  {
    const t = randomBytes(16).toString("hex");
    await db
      .collection("sessions")
      .insertOne({ sessionToken: t, userId, expires: new Date(Date.now() - 1000) });
    const res = await get("/api/me", `authjs.session-token=${t}`);
    check("expired session → 401", res.status === 401);
  }

  // 8. CSRF guard on our own API mutations
  {
    const res = await fetch(`${base}/api/me`, {
      method: "POST",
      headers: { origin: "https://evil.example" },
    });
    check(
      "cross-origin POST to app API is not accepted",
      res.status === 403 || res.status === 405,
      String(res.status),
    );
  }

  // 9. Security headers
  {
    const res = await get("/");
    check(
      "security headers present",
      res.headers.get("x-content-type-options") === "nosniff" &&
        res.headers.get("x-frame-options") === "DENY" &&
        !res.headers.has("x-powered-by"),
    );
  }
} catch (err) {
  check("smoke test crashed", false, String(err));
  console.error(serverLog.slice(-4000));
} finally {
  await cleanup();
}

const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
if (failed) {
  console.log("\n--- server log (tail) ---\n" + serverLog.slice(-3000));
}
process.exit(failed ? 1 : 0);
