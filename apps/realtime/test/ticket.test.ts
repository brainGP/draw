import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { signTicket, verifyTicket } from "../src/ticket.ts";
import { loadConfig } from "../src/config.ts";

const SECRET = "s".repeat(40);
const ROOM = "a".repeat(24);
const USER = "b".repeat(24);

describe("tickets", () => {
  it("round-trips room and user", () => {
    const r = verifyTicket(SECRET, signTicket(SECRET, ROOM, USER));
    assert.ok(r.ok);
    assert.equal(r.ticket.room, ROOM);
    assert.equal(r.ticket.user, USER);
  });
  it("refuses tampering, other secrets, expiry and over-long lives", () => {
    const t = signTicket(SECRET, ROOM, USER);
    const [body, mac] = t.split(".");
    const forged = Buffer.from(
      Buffer.from(body, "base64url").toString().replace(USER, "c".repeat(24)),
    ).toString("base64url");
    assert.deepEqual(verifyTicket(SECRET, `${forged}.${mac}`), { ok: false, reason: "signature" });
    assert.equal(verifyTicket("t".repeat(40), t).ok, false);
    assert.deepEqual(verifyTicket(SECRET, t, Date.now() + 61_000), {
      ok: false,
      reason: "expired",
    });
    const long = signTicket(SECRET, ROOM, USER, Date.now(), 3_600_000);
    assert.deepEqual(verifyTicket(SECRET, long), { ok: false, reason: "lifetime" });
    for (const junk of ["", ".", "a.b.c", "x".repeat(600)])
      assert.equal(verifyTicket(SECRET, junk).ok, false);
  });
  it("won't sign ids that aren't ids", () => {
    assert.throws(() => signTicket(SECRET, "room1", USER));
  });
});

describe("config", () => {
  const good = {
    REDIS_URL: "rediss://default:x@example.upstash.io:6379",
    REALTIME_TICKET_SECRET: SECRET,
    ALLOWED_ORIGINS: "https://draw.example",
  };
  it("accepts TLS Redis and https origins", () => {
    const c = loadConfig(good);
    assert.equal(c.onFly, false);
    assert.ok(c.allowedOrigins.has("https://draw.example"));
  });
  it("refuses plain redis:// to another host, short secrets, http origins, and never echoes values", () => {
    let msg = "";
    try {
      loadConfig({
        ...good,
        REDIS_URL: "redis://default:hunter2@example.upstash.io:6379",
        REALTIME_TICKET_SECRET: "short",
        ALLOWED_ORIGINS: "http://draw.example",
      });
    } catch (e) {
      msg = (e as Error).message;
    }
    assert.match(msg, /REDIS_URL must use TLS/);
    assert.match(msg, /REALTIME_TICKET_SECRET/);
    assert.match(msg, /ALLOWED_ORIGINS must be https/);
    assert.doesNotMatch(msg, /hunter2|short/);
  });
  it("idle stop: off by default; 0 or at least 10 s", () => {
    assert.equal(loadConfig(good).idleStopMs, 0);
    assert.equal(loadConfig({ ...good, IDLE_STOP_MS: "60000" }).idleStopMs, 60_000);
    for (const bad of ["500", "-1", "soon"])
      assert.throws(() => loadConfig({ ...good, IDLE_STOP_MS: bad }), /IDLE_STOP_MS/);
  });
});
