import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { randomBytes } from "node:crypto";
import WebSocket from "ws";
import { createClient } from "@redis/client";
import { startTestRedis, type TestRedis } from "../../web/test/helpers/redis.ts";
import { startServer, PROTOCOL, type Server } from "../src/server.ts";
import { signTicket } from "../src/ticket.ts";
import type { Config } from "../src/config.ts";

const SECRET = randomBytes(32).toString("hex");
const ORIGIN = "http://localhost:3000";
const hex = () => randomBytes(12).toString("hex");

let redis: TestRedis;
const prefix = `t${randomBytes(4).toString("hex")}:`;
const servers: Server[] = [];

function cfg(machineId: string, onFly = false): Config {
  return {
    port: 0,
    redisUrl: redis.url,
    redisPrefix: prefix,
    ticketSecret: SECRET,
    allowedOrigins: new Set([ORIGIN]),
    machineId,
    onFly,
    replayStatus: 307,
  };
}
async function server(machineId: string, onFly = false) {
  const s = await startServer(cfg(machineId, onFly));
  servers.push(s);
  return s;
}

type Opened = { ws: WebSocket; hello: { machine: string; owner: boolean }; inbox: unknown[] };

/** Opens a room socket, or resolves with the HTTP status (and headers) of a refusal. */
function open(
  s: Server,
  room: string,
  opts: { user?: string; ticket?: string; origin?: string; protocols?: string[] } = {},
): Promise<Opened | { status: number; headers: http.IncomingHttpHeaders }> {
  const ticket = opts.ticket ?? signTicket(SECRET, room, opts.user ?? hex());
  const ws = new WebSocket(
    `ws://127.0.0.1:${s.port}/rooms/${room}`,
    opts.protocols ?? [PROTOCOL, `t.${ticket}`],
    {
      origin: opts.origin ?? ORIGIN,
    },
  );
  const inbox: unknown[] = [];
  return new Promise((resolve, reject) => {
    ws.on("unexpected-response", (_req, res) =>
      resolve({ status: res.statusCode!, headers: res.headers }),
    );
    ws.on("error", reject);
    ws.on("message", (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.t === "hello") resolve({ ws, hello: m, inbox });
      else inbox.push(m);
    });
  });
}
const opened = (x: Awaited<ReturnType<typeof open>>): Opened => {
  if (!("ws" in x)) throw new Error(`refused with ${x.status}`);
  return x;
};
/** The HTTP status of a refused connection (101 if it was accepted, then closed). */
const status = async (p: ReturnType<typeof open>) => {
  const r = await p;
  if ("ws" in r) {
    r.ws.close();
    return 101;
  }
  return r.status;
};
const until = async (fn: () => boolean, ms = 2000) => {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
};

before(async () => {
  redis = await startTestRedis();
});
after(async () => {
  for (const s of servers) await s.shutdown();
  await redis.dispose();
});

describe("who may connect", () => {
  it("refuses a missing, forged, expired, other-room or reused ticket, and a foreign origin", async () => {
    const s = await server("m-auth");
    const room = hex();
    assert.equal(await status(open(s, room, { protocols: [PROTOCOL] })), 401);
    assert.equal(
      await status(open(s, room, { ticket: signTicket("x".repeat(64), room, hex()) })),
      401,
    );
    assert.equal(
      await status(
        open(s, room, { ticket: signTicket(SECRET, room, hex(), Date.now() - 120_000) }),
      ),
      401,
    );
    assert.equal(await status(open(s, room, { ticket: signTicket(SECRET, hex(), hex()) })), 403);
    assert.equal(await status(open(s, room, { origin: "https://evil.example" })), 403);
    assert.equal(
      await status(open(s, room, { protocols: ["t." + signTicket(SECRET, room, hex())] })),
      400,
    );

    const ticket = signTicket(SECRET, room, hex());
    const first = opened(await open(s, room, { ticket }));
    assert.equal(await status(open(s, room, { ticket })), 401, "a ticket opens one socket only");
    first.ws.close();
    assert.equal(s.stats.refused["ticket:replay"], 1);
  });

  it("limits sockets per user", async () => {
    const s = await server("m-limit");
    const room = hex();
    const user = hex();
    const socks = [];
    for (let i = 0; i < 5; i++) socks.push(opened(await open(s, room, { user })));
    assert.equal(await status(open(s, room, { user })), 429);
    for (const o of socks) o.ws.close();
  });
});

describe("rooms", () => {
  it("relays to the room only, from the ticket's user, never to the sender", async () => {
    const s = await server("m-relay");
    const [roomA, roomB] = [hex(), hex()];
    const ada = hex();
    const a = opened(await open(s, roomA, { user: ada }));
    const b = opened(await open(s, roomA));
    const other = opened(await open(s, roomB));
    a.ws.send(JSON.stringify({ t: "live", d: { strokeId: "s1", from: "someone-else" } }));
    await until(() => b.inbox.length === 1);
    await new Promise((r) => setTimeout(r, 100));
    assert.deepEqual(b.inbox[0], {
      t: "live",
      from: ada,
      d: { strokeId: "s1", from: "someone-else" },
    });
    assert.equal(a.inbox.length, 0);
    assert.equal(other.inbox.length, 0, "no leak into another room");
    for (const o of [a, b, other]) o.ws.close();
  });

  it("closes sockets that send junk, binary, or too much", async () => {
    const s = await server("m-junk");
    const room = hex();
    const closeCode = (o: Opened) => new Promise<number>((r) => o.ws.on("close", (c) => r(c)));
    const a = opened(await open(s, room));
    a.ws.send("not json");
    assert.equal(await closeCode(a), 1007);
    const b = opened(await open(s, room));
    b.ws.send(JSON.stringify({ t: "admin", d: {} }));
    assert.equal(await closeCode(b), 1008);
    const c = opened(await open(s, room));
    c.ws.send(Buffer.from([1, 2, 3]));
    assert.equal(await closeCode(c), 1003);
    const d = opened(await open(s, room));
    d.ws.send(JSON.stringify({ t: "live", d: { pad: "x".repeat(20_000) } }));
    assert.equal(await closeCode(d), 1009);
  });

  it("drops a flood beyond the burst allowance, then closes it", async () => {
    const s = await server("m-flood");
    const room = hex();
    const flood = opened(await open(s, room));
    const listener = opened(await open(s, room));
    const closed = new Promise<number>((r) => flood.ws.on("close", (c) => r(c)));
    for (let i = 0; i < 400; i++) flood.ws.send(JSON.stringify({ t: "live", d: { i } }));
    assert.equal(await closed, 1008);
    await until(() => listener.inbox.length >= 55);
    assert.ok(listener.inbox.length <= 70, `burst allowance only, got ${listener.inbox.length}`);
    listener.ws.close();
  });

  it("delivers across instances when a room is split (no routing)", async () => {
    const [s1, s2] = [await server("m-x1"), await server("m-x2")];
    const room = hex();
    const a = opened(await open(s1, room));
    const b = opened(await open(s2, room));
    a.ws.send(JSON.stringify({ t: "live", d: { k: 1 } }));
    b.ws.send(JSON.stringify({ t: "live", d: { k: 2 } }));
    await until(() => a.inbox.length === 1 && b.inbox.length === 1);
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(a.inbox.length, 1, "no duplicate of its own message");
    a.ws.close();
    b.ws.close();
  });
});

describe("routing (Fly)", () => {
  it("sends a connection to the room's owner with fly-replay, ticket unspent", async () => {
    const owner = await server("fly-owner", true);
    const other = await server("fly-other", true);
    const room = hex();
    const a = opened(await open(owner, room));
    assert.deepEqual(a.hello, { t: "hello", machine: "fly-owner", room, owner: true } as never);

    const ticket = signTicket(SECRET, room, hex());
    const r = await open(other, room, { ticket });
    assert.ok(!("ws" in r));
    assert.equal(r.status, 307);
    assert.equal(r.headers["fly-replay"], "instance=fly-owner");
    // Fly replays the same request to the owner: the ticket still works there.
    const b = opened(await open(owner, room, { ticket }));
    assert.equal(b.hello.machine, "fly-owner");
    assert.equal(other.stats.replayed, 1);
    a.ws.close();
    b.ws.close();
  });

  it("releases a room when its last socket leaves, and on shutdown tells clients to reconnect", async () => {
    const s = await server("fly-drain", true);
    const room = hex();
    const peek = createClient({ url: redis.url });
    await peek.connect();
    const key = `${prefix}room:${room}:owner`;
    const a = opened(await open(s, room));
    assert.equal(await peek.get(key), "fly-drain");
    a.ws.close();
    await until(() => !s.rooms.has(room));
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(await peek.get(key), null);

    const b = opened(await open(s, room));
    const closed = new Promise<number>((r) => b.ws.on("close", (c) => r(c)));
    b.ws.on("message", (raw) => {
      if (JSON.parse(raw.toString()).t === "reconnect") b.ws.close(1000);
    });
    await s.shutdown();
    assert.equal(await closed, 1000);
    assert.equal(await peek.get(key), null, "a drained instance owns nothing");
    const health = await fetch(`http://127.0.0.1:${s.port}/healthz`).catch(() => null);
    assert.equal(health, null, "no longer listening");
    await peek.close();
  });

  it("refuses new sockets while Redis is away, and takes them again after", async () => {
    const s = await server("m-outage");
    const room = hex();
    await redis.stop();
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(await status(open(s, room)), 503);
    await redis.start();
    const end = Date.now() + 15_000;
    let ok: Awaited<ReturnType<typeof open>> | null = null;
    while (Date.now() < end) {
      ok = await open(s, room);
      if ("ws" in ok) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    opened(ok!).ws.close();
  });
});
