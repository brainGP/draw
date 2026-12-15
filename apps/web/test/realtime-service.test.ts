import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";
import { RoomBus, type BusEvent } from "@/lib/realtime/bus";
import { RedisTransport } from "@/lib/realtime/transport";
import { joinPresence } from "@/lib/realtime/presence";
import { signGrant, signTicket } from "@/lib/realtime/tickets";
import { startTestRedis, type TestRedis } from "./helpers/redis";

/**
 * The two halves together, with nothing faked: the realtime service (apps/realtime) on a
 * real redis-server, passes signed by this app's own code, and this app's room bus
 * receiving what the service publishes, as every room stream does.
 */

type Server = {
  port: number;
  shutdown: () => Promise<void>;
  stats: { relayed: number; skipped: number };
};
type ServerModule = {
  startServer: (cfg: Record<string, unknown>) => Promise<Server>;
  PROTOCOL: string;
};
// Loaded by path at run time: the service is its own package (Node type stripping, `.ts`
// imports), outside this app's type check.
const SERVICE = new URL("../../realtime/src/server.ts", import.meta.url).href;

const SECRET = randomBytes(32).toString("hex");
const ORIGIN = "http://localhost:3000";
const PREFIX = `rt${randomBytes(4).toString("hex")}:`;
const hex = () => randomBytes(12).toString("hex");

let redis: TestRedis;
let service: Server;
let bus: RoomBus;
let PROTOCOL: string;

beforeAll(async () => {
  redis = await startTestRedis();
  const mod = (await import(/* @vite-ignore */ SERVICE)) as ServerModule;
  PROTOCOL = mod.PROTOCOL;
  service = await mod.startServer({
    port: 0,
    redisUrl: redis.url,
    redisPrefix: PREFIX,
    ticketSecret: SECRET,
    allowedOrigins: new Set([ORIGIN]),
    machineId: "m-it",
    onFly: false,
    replayStatus: 307,
    idleStopMs: 0,
  });
  bus = new RoomBus(new RedisTransport(redis.url), PREFIX);
}, 60_000);
afterAll(async () => {
  await bus?.close();
  await service?.shutdown();
  await redis?.dispose();
});

/**
 * Opens a room socket with Node's own WebSocket client (no package: this file is type-checked
 * by the app's build). Node's client takes extra headers, so it can send the Origin the
 * service checks, as a browser would.
 */
function connect(room: string, user: string, listen = false) {
  const NodeWebSocket = WebSocket as unknown as new (
    url: string,
    init: { protocols: string[]; headers: Record<string, string> },
  ) => WebSocket;
  const ws = new NodeWebSocket(`ws://127.0.0.1:${service.port}/rooms/${room}`, {
    protocols: [PROTOCOL, `t.${signTicket(SECRET, room, user)}`, ...(listen ? ["rx.1"] : [])],
    headers: { origin: ORIGIN },
  });
  const inbox: { t: string; reason?: string; d?: { userId: string; seq: number } }[] = [];
  return new Promise<{ ws: WebSocket; inbox: typeof inbox }>((resolve, reject) => {
    ws.onerror = () => reject(new Error("the socket was refused or failed"));
    ws.onmessage = (ev: MessageEvent) => {
      const m = JSON.parse(String(ev.data));
      if (m.t === "hello") resolve({ ws, inbox });
      else inbox.push(m);
    };
  });
}

describe("realtime service → room bus", () => {
  it("a granted slice reaches the room's listeners as a live event from the ticket's user", async () => {
    const [room, other, canvas, ada] = [hex(), hex(), hex(), hex()];
    const heard: BusEvent[] = [];
    const elsewhere: BusEvent[] = [];
    const sub = bus.subscribe(room, (e) => heard.push(e));
    const sub2 = bus.subscribe(other, (e) => elsewhere.push(e));
    expect(await sub.ready).toBe(true);
    expect(await sub2.ready).toBe(true);
    // Someone else has the room open, as a room stream does it (subscribe, then presence).
    const bo = await joinPresence(room, hex(), bus);

    const c = await connect(room, ada);
    c.ws.send(JSON.stringify({ t: "grant", g: signGrant(SECRET, room, ada, canvas, 20_000) }));
    await vi.waitFor(() => expect(c.inbox[0]?.t).toBe("granted"));
    const style = { color: 0x336699, size: 6, opacity: 0.8, erase: false };
    for (let seq = 0; seq < 3; seq++)
      c.ws.send(
        JSON.stringify({
          t: "live",
          d: { projectId: canvas, strokeId: "st", seq, pts: [seq, 1, 1], style, done: seq === 2 },
        }),
      );
    await vi.waitFor(() => expect(heard.filter((e) => e.type === "live")).toHaveLength(3));
    const live = heard.filter((e) => e.type === "live");
    expect(live.map((e) => e.type === "live" && e.seq)).toEqual([0, 1, 2]);
    expect(live[0]).toMatchObject({
      type: "live",
      roomId: room,
      projectId: canvas,
      userId: ada,
      strokeId: "st",
      pts: [0, 1, 1],
      style,
      done: false,
    });
    expect(elsewhere).toHaveLength(0);

    // Without a grant for it: refused, nothing published.
    const before = heard.length;
    c.ws.send(
      JSON.stringify({
        t: "live",
        d: { projectId: hex(), strokeId: "x", seq: 0, pts: [], style, done: true },
      }),
    );
    await vi.waitFor(() => expect(c.inbox.at(-1)).toMatchObject({ t: "refused", reason: "grant" }));
    await new Promise((r) => setTimeout(r, 100));
    expect(heard).toHaveLength(before);

    c.ws.close();
    await bo.leave();
    sub.close();
    sub2.close();
  });

  it("with the site's grant: straight to a socket on the machine; Redis only for a stream-only viewer", async () => {
    const [room, canvas, ada, bo, cy] = [hex(), hex(), hex(), hex(), hex()];
    const heard: BusEvent[] = [];
    const sub = bus.subscribe(room, (e) => heard.push(e));
    expect(await sub.ready).toBe(true);
    const boStream = await joinPresence(room, bo, bus); // Bo: stream and socket
    const a = await connect(room, ada, true);
    const b = await connect(room, bo, true);
    const g = signGrant(SECRET, room, ada, canvas, 20_000, Date.now(), [ada, bo, cy]);
    a.ws.send(JSON.stringify({ t: "grant", g }));
    await vi.waitFor(() => expect(a.inbox[0]?.t).toBe("granted"));
    await new Promise((r) => setTimeout(r, 100)); // the service's first look at who is there
    const style = { color: 1, size: 4, opacity: 1, erase: false };
    let seq = 0;
    const slice = () =>
      a.ws.send(
        JSON.stringify({
          t: "live",
          d: { projectId: canvas, strokeId: "st", seq: seq++, pts: [1, 1, 1], style, done: false },
        }),
      );
    slice();
    slice();
    await vi.waitFor(() => expect(b.inbox.filter((m) => m.t === "live")).toHaveLength(2));
    expect(b.inbox.find((m) => m.t === "live")!.d).toMatchObject({ userId: ada, seq: 0 });
    await new Promise((r) => setTimeout(r, 100));
    expect(heard.filter((e) => e.type === "live")).toHaveLength(0);

    // Cy has only the room stream: once the service sees Cy, slices go through Redis too.
    const cyStream = await joinPresence(room, cy, bus);
    await vi.waitFor(
      () => {
        slice();
        expect(heard.filter((e) => e.type === "live").length).toBeGreaterThan(0);
      },
      { timeout: 2_500, interval: 90 },
    );
    a.ws.close();
    b.ws.close();
    await boStream.leave();
    await cyStream.leave();
    sub.close();
  });

  it("reads the site's presence: nothing published while the drawer is alone, then live once someone joins", async () => {
    const [room, canvas, ada] = [hex(), hex(), hex()];
    const heard: BusEvent[] = [];
    const sub = bus.subscribe(room, (e) => heard.push(e));
    expect(await sub.ready).toBe(true);
    const mine = await joinPresence(room, ada, bus); // the drawer's own room stream
    const c = await connect(room, ada);
    c.ws.send(JSON.stringify({ t: "grant", g: signGrant(SECRET, room, ada, canvas, 20_000) }));
    await vi.waitFor(() => expect(c.inbox[0]?.t).toBe("granted"));
    await new Promise((r) => setTimeout(r, 100)); // the service's first look at who is there
    const style = { color: 1, size: 4, opacity: 1, erase: false };
    let seq = 0;
    const slice = () =>
      c.ws.send(
        JSON.stringify({
          t: "live",
          d: { projectId: canvas, strokeId: "st", seq: seq++, pts: [1, 1, 1], style, done: false },
        }),
      );
    const skipped = service.stats.skipped;
    for (let i = 0; i < 3; i++) slice();
    await vi.waitFor(() => expect(service.stats.skipped).toBe(skipped + 3));
    expect(heard.filter((e) => e.type === "live")).toHaveLength(0);

    const bo = await joinPresence(room, hex(), bus);
    await vi.waitFor(
      () => {
        slice();
        expect(heard.filter((e) => e.type === "live").length).toBeGreaterThan(0);
      },
      { timeout: 2_500, interval: 90 },
    );
    c.ws.close();
    await bo.leave();
    await mine.leave();
    sub.close();
  });
});
