/**
 * Stage 2 spike check, run against the deployed realtime service (2+ Fly Machines):
 *   1. routing: every socket for a room lands on one machine (fly-replay works on upgrades);
 *   2. spread: different rooms land on different machines;
 *   3. strokes: a slice with a valid draw grant is accepted; one without is refused;
 *   4. security: no ticket, a foreign Origin, a reused ticket are all refused;
 *   5. latency: ping round trips;
 *   6. config: the site (ORIGIN/api/health) and the service (/healthz) report the same Redis
 *      fingerprint, i.e. the same Redis database, prefix and secret. If they differ, strokes
 *      sent over the socket go where the site doesn't listen: nobody sees them live.
 *
 * Usage (values come from your shell; nothing is printed back):
 *   REALTIME_URL=wss://<app>.fly.dev REALTIME_TICKET_SECRET=... ORIGIN=https://<your site> \
 *     npm run spike:check -w @drawtogether/realtime
 *
 * Uses random room, user and canvas ids: no real rooms or people are touched. The accepted
 * probe slices go to those random rooms' channels, which nobody listens to.
 */
import { randomBytes } from "node:crypto";
import WebSocket from "ws";
import { signGrant, signTicket } from "../src/ticket.ts";

const base = process.env.REALTIME_URL ?? "";
const secret = process.env.REALTIME_TICKET_SECRET ?? "";
const origin = process.env.ORIGIN ?? "";
if (!/^wss?:\/\//.test(base) || secret.length < 32 || !/^https?:\/\//.test(origin)) {
  console.error("Set REALTIME_URL (wss://…), REALTIME_TICKET_SECRET and ORIGIN in your shell.");
  process.exit(2);
}
const ROOMS = Number(process.env.ROOMS ?? 6);
const PER_ROOM = Number(process.env.PER_ROOM ?? 8);
const hex = () => randomBytes(12).toString("hex");

type Sock = {
  ws: WebSocket;
  machine: string;
  user: string;
  inbox: { t: string; reason?: string }[];
};

function connect(
  room: string,
  o: { ticket?: string; origin?: string } = {},
): Promise<Sock | number> {
  const user = hex();
  const ticket = o.ticket ?? signTicket(secret, room, user);
  const ws = new WebSocket(`${base}/rooms/${room}`, ["dt.v1", `t.${ticket}`], {
    origin: o.origin ?? origin,
  });
  return new Promise((resolve) => {
    const timer = setTimeout(() => (ws.terminate(), resolve(0)), 10_000);
    ws.on("unexpected-response", (_q, res) => (clearTimeout(timer), resolve(res.statusCode ?? 0)));
    ws.on("error", () => (clearTimeout(timer), resolve(-1)));
    const s: Sock = { ws, machine: "", user, inbox: [] };
    ws.on("message", (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.t === "hello") {
        clearTimeout(timer);
        s.machine = m.machine;
        resolve(s);
      } else s.inbox.push(m);
    });
  });
}

const results: { check: string; ok: boolean; detail: string }[] = [];
const report = (check: string, ok: boolean, detail: string) => {
  results.push({ check, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${check}: ${detail}`);
};

// 1–2. Routing and spread.
const rooms: { id: string; socks: Sock[]; failed: number }[] = [];
for (let r = 0; r < ROOMS; r++) {
  const id = hex();
  const socks: Sock[] = [];
  let failed = 0;
  for (let i = 0; i < PER_ROOM; i++) {
    const s = await connect(id);
    if (typeof s === "number") failed++;
    else socks.push(s);
  }
  rooms.push({ id, socks, failed });
}
const split = rooms.filter((r) => new Set(r.socks.map((s) => s.machine)).size > 1);
const failed = rooms.reduce((n, r) => n + r.failed, 0);
report(
  "routing",
  split.length === 0 && failed === 0,
  `${ROOMS} rooms × ${PER_ROOM} sockets; ${split.length} rooms split across machines; ${failed} refused`,
);
const machines = new Set(rooms.flatMap((r) => r.socks.map((s) => s.machine)));
report(
  "spread",
  machines.size > 1,
  `${machines.size} machine(s) used (needs 2+ running for routing to mean anything)`,
);

// 3. Strokes: in each room, the first socket gets a grant for a canvas, sends a slice for it
// (accepted: no answer) and one for another canvas (refused).
const probeSlice = (canvas: string) => ({
  projectId: canvas,
  strokeId: "probe",
  seq: 0,
  pts: [1, 2, 1],
  style: { color: 0, size: 4, opacity: 1, erase: false },
  done: true,
});
for (const r of rooms) {
  const s = r.socks[0];
  if (!s) continue;
  const canvas = hex();
  s.ws.send(JSON.stringify({ t: "grant", g: signGrant(secret, r.id, s.user, canvas, 20_000) }));
  s.ws.send(JSON.stringify({ t: "live", d: probeSlice(canvas) }));
  s.ws.send(JSON.stringify({ t: "live", d: probeSlice(hex()) }));
}
await new Promise((res) => setTimeout(res, 1500));
let wrong = 0;
for (const r of rooms) {
  const got = (r.socks[0]?.inbox ?? []).map((m) =>
    m.t === "refused" ? `refused:${m.reason}` : m.t,
  );
  if (got.join(",") !== "granted,refused:grant") wrong++;
}
report(
  "strokes",
  wrong === 0,
  `${wrong} rooms answered differently from: granted, then one refused`,
);

// 4. Security.
const room = hex();
const noTicket = await new Promise<number>((resolve) => {
  const ws = new WebSocket(`${base}/rooms/${room}`, ["dt.v1"], { origin });
  ws.on("unexpected-response", (_q, res) => resolve(res.statusCode ?? 0));
  ws.on("open", () => (ws.close(), resolve(101)));
  ws.on("error", () => resolve(-1));
});
const foreign = await connect(room, { origin: "https://evil.example" });
const ticket = signTicket(secret, room, hex());
const once = await connect(room, { ticket });
const twice = await connect(room, { ticket });
report(
  "security",
  noTicket === 401 && foreign === 403 && typeof once !== "number" && twice === 401,
  `no ticket → ${noTicket}, foreign origin → ${typeof foreign === "number" ? foreign : 101}, reused ticket → ${typeof twice === "number" ? twice : 101}`,
);
if (typeof once !== "number") once.ws.close();

// 5. Latency.
const probe = rooms[0]?.socks[0];
if (probe) {
  const rtts: number[] = [];
  for (let i = 0; i < 20; i++) {
    const t0 = performance.now();
    await new Promise<void>((res) => {
      const on = (raw: WebSocket.RawData) => {
        if (JSON.parse(raw.toString()).t === "pong") {
          probe.ws.off("message", on);
          res();
        }
      };
      probe.ws.on("message", on);
      probe.ws.send(JSON.stringify({ t: "ping", n: i }));
    });
    rtts.push(performance.now() - t0);
  }
  rtts.sort((a, b) => a - b);
  report(
    "latency",
    true,
    `ping p50 ${rtts[10].toFixed(1)} ms, max ${rtts[19].toFixed(1)} ms (from this machine)`,
  );
}

// 6. Config: both sides publish/listen on the same Redis database and prefix, same secret.
const httpBase = base.replace(/^ws/, "http");
const fingerprints = async () => {
  const site = (await fetch(`${origin}/api/health`).then((r) => r.json())) as {
    realtime?: { redis?: string | null };
  };
  const svc = new Set<string>();
  for (let i = 0; i < 6; i++) {
    const h = (await fetch(`${httpBase}/healthz`).then((r) => r.json())) as { redis?: string };
    svc.add(h.redis ?? "missing");
  }
  return { site: site.realtime?.redis ?? "missing", service: [...svc] };
};
try {
  const fp = await fingerprints();
  const same = fp.service.length === 1 && fp.service[0] === fp.site && fp.site !== "missing";
  report(
    "config",
    same,
    same
      ? "the site and the service use the same Redis database, prefix and secret"
      : fp.site === "missing"
        ? "the site reports no realtime fingerprint (REALTIME_URL/REALTIME_TICKET_SECRET unset on the site, or an older deployment)"
        : "MISMATCH: the site and the service differ in Redis database, REDIS_PREFIX or REALTIME_TICKET_SECRET. Strokes sent over the socket won't reach the site",
  );
} catch {
  report("config", false, "couldn't read /api/health or /healthz");
}

for (const r of rooms) for (const s of r.socks) s.ws.close();
const ok = results.every((r) => r.ok);
console.log(ok ? "\nSpike passed." : "\nSpike failed: see FAIL lines.");
process.exit(ok ? 0 : 1);
