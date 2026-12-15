import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { CurrentUser } from "@/lib/auth/session";
import { realtimeConfig } from "@/lib/realtime/config";
import { createTransport } from "@/lib/realtime/transport";
import { makeUser, startReplSet } from "./helpers/replset";

/**
 * Hardening: Redis settings are checked on their own. A bad one turns live strokes and
 * presence off (and says why, without the value); it never breaks the routes that only
 * need MongoDB. And `memory:` is refused in production.
 */

const SECRET = "tok3n-s3cr3t-value";

describe("realtime settings", () => {
  const prod = { NODE_ENV: "production" };
  const dev = { NODE_ENV: "development" };

  it("accepts TLS Redis anywhere, plain redis:// only on this machine, and a prefix", () => {
    expect(
      realtimeConfig({ ...prod, REDIS_URL: `rediss://default:${SECRET}@eu1.upstash.io:6379` }),
    ).toEqual({
      mode: "redis",
      url: `rediss://default:${SECRET}@eu1.upstash.io:6379`,
      prefix: "dt:",
    });
    expect(
      realtimeConfig({ ...prod, REDIS_URL: "redis://127.0.0.1:6390", REDIS_PREFIX: "e2e:" }),
    ).toMatchObject({ mode: "redis", prefix: "e2e:" });
    expect(realtimeConfig({ ...dev, REDIS_URL: "redis://localhost:6379" }).mode).toBe("redis");
  });

  it("turns realtime off for malformed URLs and prefixes, naming the rule but never the value", () => {
    const bad = [
      `https://default:${SECRET}@eu1.upstash.io`, // the REST URL by mistake
      `redis://default:${SECRET}@eu1.upstash.io:6379`, // no TLS to a remote host
      `rediss//default:${SECRET}@eu1.upstash.io`, // typo
      `${SECRET}`,
      "rediss://",
    ];
    for (const REDIS_URL of bad) {
      const c = realtimeConfig({ ...prod, REDIS_URL });
      expect(c.mode, REDIS_URL).toBe("off");
      if (c.mode !== "off") continue;
      expect(c.reason).toBe("invalid");
      expect(c.problems.join(" ")).toMatch(/REDIS_URL/);
      expect(JSON.stringify(c)).not.toContain(SECRET);
    }
    const prefix = realtimeConfig({
      ...prod,
      REDIS_URL: "rediss://eu1.upstash.io:6379",
      REDIS_PREFIX: "no-colon",
    });
    expect(prefix).toMatchObject({ mode: "off", reason: "invalid", prefix: "dt:" });
    // Bad values are off in development too: never a silent fallback to something else.
    expect(realtimeConfig({ ...dev, REDIS_URL: "https://x.upstash.io" }).mode).toBe("off");
  });

  it("missing: in-process in development and tests, off in production", () => {
    expect(realtimeConfig({ ...dev })).toEqual({ mode: "memory", prefix: "dt:" });
    expect(realtimeConfig({ NODE_ENV: "test", REDIS_URL: "" }).mode).toBe("memory");
    expect(realtimeConfig({ ...prod })).toEqual({
      mode: "off",
      prefix: "dt:",
      reason: "missing",
      problems: ["REDIS_URL is not set"],
    });
  });

  it("refuses memory: in production (it would split rooms across instances)", () => {
    const c = realtimeConfig({ ...prod, REDIS_URL: "memory:" });
    expect(c).toMatchObject({ mode: "off", reason: "invalid" });
    expect(c.mode === "off" && c.problems[0]).toMatch(/memory: is for development and tests/);
    expect(realtimeConfig({ ...dev, REDIS_URL: "memory:" }).mode).toBe("memory");
    expect(realtimeConfig({ NODE_ENV: "test", REDIS_URL: "memory:" }).mode).toBe("memory");
  });

  it("an off transport logs the problem once, without the value, and refuses work", async () => {
    const lines: string[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((l: string) => void lines.push(l));
    try {
      const t = createTransport(
        realtimeConfig({ ...prod, REDIS_URL: `redis://default:${SECRET}@eu1.upstash.io:6379` }),
      );
      expect(t.kind).toBe("off");
      expect(t.healthy).toBe(false);
      await expect(t.publish("c", "m")).rejects.toThrow(/Realtime is off/);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/realtime is off/);
      expect(lines[0]).toMatch(/must use TLS/);
      expect(lines[0]).not.toContain(SECRET);
    } finally {
      spy.mockRestore();
    }
  });
});

// The routes, with an invalid REDIS_URL: MongoDB work goes on, live strokes are refused.
const currentUser = vi.hoisted(() => ({ value: null as CurrentUser | null }));
vi.mock("@/lib/auth/session", () => ({
  getCurrentUser: async () => currentUser.value,
  requireUser: async () => currentUser.value,
}));
vi.mock("next/server", async (orig) => ({
  ...(await orig<typeof import("next/server")>()),
  connection: async () => {},
}));

const rooms = await import("@/app/api/rooms/route");
const item = await import("@/app/api/rooms/[id]/route");
const live = await import("@/app/api/rooms/[id]/live/route");
const stream = await import("@/app/api/rooms/[id]/stream/route");
const sync = await import("@/app/api/projects/[id]/sync/route");

const ORIGIN = "http://localhost:3000";
const ctx = (id = "") => ({ params: Promise.resolve({ id }) });
function req(path: string, init: RequestInit & { json?: unknown; bytes?: Uint8Array } = {}) {
  const headers = new Headers(init.headers);
  headers.set("host", "localhost:3000");
  if (init.method && init.method !== "GET") headers.set("origin", ORIGIN);
  let body = init.body;
  if (init.json !== undefined) {
    headers.set("content-type", "application/json");
    body = JSON.stringify(init.json);
  }
  if (init.bytes !== undefined) {
    headers.set("content-type", "application/octet-stream");
    body = init.bytes as BodyInit;
  }
  return new Request(ORIGIN + path, { ...init, headers, body });
}

const g = globalThis as { __dtRoomBus?: { close(): Promise<void> } };
async function resetBus() {
  await g.__dtRoomBus?.close();
  g.__dtRoomBus = undefined;
}

let db: Awaited<ReturnType<typeof startReplSet>>;
let goodUrl: string | undefined;
beforeAll(async () => {
  db = await startReplSet("drawtogether_realtime_config_test");
  goodUrl = process.env.REDIS_URL;
  await resetBus();
  process.env.REDIS_URL = `https://default:${SECRET}@eu1.upstash.io`; // the REST URL by mistake
}, 120_000);
afterAll(async () => {
  await resetBus();
  process.env.REDIS_URL = goodUrl;
  await db?.stop();
});

describe("an invalid REDIS_URL", () => {
  it("leaves rooms, canvases and their MongoDB routes working; only live strokes are refused", async () => {
    const errors: string[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((l: string) => void errors.push(l));
    try {
      const id = await makeUser("Ada");
      currentUser.value = {
        id,
        name: "Ada",
        email: "ada@example.com",
        image: null,
        username: null,
      };
      const created = await rooms.POST(
        req("/api/rooms", { method: "POST", json: { mode: "shared" } }),
        { params: Promise.resolve({}) } as never,
      );
      expect(created.status).toBe(201);
      const room = ((await created.json()) as { room: { id: string } }).room;
      const got = await item.GET(req(`/api/rooms/${room.id}`), ctx(room.id));
      expect(got.status).toBe(200);
      const started = await item.PATCH(
        req(`/api/rooms/${room.id}`, { method: "PATCH", json: { action: "start" } }),
        ctx(room.id),
      );
      expect(started.status).toBe(200);
      const canvasId = (
        (await started.json()) as { room: { participants: { canvasId: string | null }[] } }
      ).room.participants[0].canvasId!;
      const opened = await sync.POST(
        req(`/api/projects/${canvasId}/sync`, { method: "POST", bytes: new Uint8Array() }),
        ctx(canvasId),
      );
      expect(opened.status).toBe(200);

      // Live strokes: refused, not queued, not written to MongoDB.
      const slice = await live.POST(
        req(`/api/rooms/${room.id}/live`, {
          method: "POST",
          json: {
            projectId: canvasId,
            strokeId: "s1",
            seq: 0,
            pts: [1, 2, 0.5],
            style: { color: 0, size: 4, opacity: 1, erase: false },
            done: false,
          },
        }),
        ctx(room.id),
      );
      expect(slice.status).toBe(503);
      expect(((await slice.json()) as { error: { code: string } }).error.code).toBe(
        "REALTIME_UNAVAILABLE",
      );

      // The room's stream still opens and says realtime is off, so the room shows it.
      const abort = new AbortController();
      const res = await stream.GET(
        req(`/api/rooms/${room.id}/stream`, { signal: abort.signal }),
        ctx(room.id),
      );
      expect(res.status).toBe(200);
      const reader = res.body!.getReader();
      let text = "";
      while (!text.includes("event: hello")) {
        const { value, done } = await reader.read();
        if (done) break;
        text += new TextDecoder().decode(value);
      }
      const hello = JSON.parse(/event: hello\ndata: (.*)\n/.exec(text)![1]) as {
        realtime: boolean;
      };
      expect(hello.realtime).toBe(false);
      abort.abort();
      await reader.cancel().catch(() => {});

      // Said once, without the token.
      expect(errors.some((l) => /realtime is off/.test(l))).toBe(true);
      expect(errors.join("\n")).not.toContain(SECRET);
    } finally {
      spy.mockRestore();
    }
  });
});
