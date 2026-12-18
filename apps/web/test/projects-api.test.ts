import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { CurrentUser } from "@/lib/auth/session";
import { MAX_PROJECTS_PER_USER } from "@/lib/projects/constants";
import { User } from "@/models/User";
import { makeUser, PNG_BYTES, startReplSet } from "./helpers/replset";

/**
 * API tests: the real route handlers (validation, authz, error envelopes, status codes)
 * against an isolated replica set. Only the session lookup is replaced; everything
 * after it is production code.
 */
const currentUser = vi.hoisted(() => ({ value: null as CurrentUser | null }));
vi.mock("@/lib/auth/session", () => ({
  getCurrentUser: async () => currentUser.value,
  requireUser: async () => currentUser.value,
}));
// Route handlers call connection() to opt out of prerendering; outside Next it's a no-op.
vi.mock("next/server", async (orig) => ({
  ...(await orig<typeof import("next/server")>()),
  connection: async () => {},
}));

const collection = await import("@/app/api/projects/route");
const item = await import("@/app/api/projects/[id]/route");
const rename = await import("@/app/api/projects/[id]/rename/route");
const duplicate = await import("@/app/api/projects/[id]/duplicate/route");
const restore = await import("@/app/api/projects/[id]/restore/route");
const open = await import("@/app/api/projects/[id]/open/route");
const thumb = await import("@/app/api/projects/[id]/thumbnail/route");
const quota = await import("@/app/api/projects/quota/route");

const ORIGIN = "http://localhost:3000";
const ctx = (id = "") => ({ params: Promise.resolve({ id }) });
const noParams = { params: Promise.resolve({}) } as never;

function req(path: string, init: RequestInit & { json?: unknown } = {}) {
  const headers = new Headers(init.headers);
  headers.set("host", "localhost:3000");
  if (init.method && init.method !== "GET" && !headers.has("origin")) headers.set("origin", ORIGIN);
  let body = init.body;
  if (init.json !== undefined) {
    headers.set("content-type", "application/json");
    body = JSON.stringify(init.json);
  }
  return new Request(ORIGIN + path, { ...init, headers, body });
}

async function signInAs(name: string, projectCount = 0) {
  const id = await makeUser(name, projectCount);
  currentUser.value = { id, name, email: `${name}@example.com`, image: null, username: null };
  return id;
}

const create = (name = "Canvas", extra = {}) =>
  collection.POST(
    req("/api/projects", {
      method: "POST",
      json: { name, canvasWidth: 1000, canvasHeight: 800, ...extra },
    }),
    noParams,
  );

let db: Awaited<ReturnType<typeof startReplSet>>;
beforeAll(async () => (db = await startReplSet("api_test")));
afterAll(async () => db?.stop());
beforeEach(async () => {
  await db.reset();
  currentUser.value = null;
});

describe("authentication", () => {
  it("rejects every endpoint without a session (401 JSON envelope)", async () => {
    const id = "a".repeat(24);
    const responses = await Promise.all([
      collection.GET(req("/api/projects"), noParams),
      create(),
      item.GET(req(`/api/projects/${id}`), ctx(id)),
      item.PATCH(req(`/api/projects/${id}`, { method: "PATCH", json: { name: "x" } }), ctx(id)),
      item.DELETE(req(`/api/projects/${id}`, { method: "DELETE" }), ctx(id)),
      rename.POST(
        req(`/api/projects/${id}/rename`, { method: "POST", json: { name: "x" } }),
        ctx(id),
      ),
      duplicate.POST(req(`/api/projects/${id}/duplicate`, { method: "POST" }), ctx(id)),
      restore.POST(req(`/api/projects/${id}/restore`, { method: "POST" }), ctx(id)),
      open.POST(req(`/api/projects/${id}/open`, { method: "POST" }), ctx(id)),
      thumb.GET(req(`/api/projects/${id}/thumbnail`), ctx(id)),
      quota.GET(req("/api/projects/quota"), noParams),
    ]);
    for (const r of responses) {
      expect(r.status).toBe(401);
      expect((await r.json()).error.code).toBe("UNAUTHORIZED");
    }
  });

  it("blocks cross-origin and origin-less mutations (CSRF)", async () => {
    await signInAs("Ada");
    const evil = await collection.POST(
      req("/api/projects", {
        method: "POST",
        headers: { origin: "https://evil.example" },
        json: { name: "x", canvasWidth: 100, canvasHeight: 100 },
      }),
      noParams,
    );
    expect(evil.status).toBe(403);
    const r = new Request(`${ORIGIN}/api/projects`, {
      method: "POST",
      headers: { host: "localhost:3000", "content-type": "application/json" },
      body: "{}",
    });
    expect((await collection.POST(r, noParams)).status).toBe(403);
  });
});

describe("create + validation", () => {
  it("creates (201) and returns the project", async () => {
    await signInAs("Ada");
    const res = await create("Hello", { backgroundTransparent: true });
    expect(res.status).toBe(201);
    const { project } = await res.json();
    expect(project).toMatchObject({ name: "Hello", role: "owner", backgroundTransparent: true });
  });

  it("returns 400 with field details for invalid input", async () => {
    await signInAs("Ada");
    const res = await create("", { canvasWidth: 99999 });
    expect(res.status).toBe(400);
    const { error } = await res.json();
    expect(error.code).toBe("BAD_REQUEST");
    expect(Object.keys(error.details.fields)).toEqual(
      expect.arrayContaining(["name", "canvasWidth"]),
    );
  });

  it("returns 400 for malformed JSON, wrong content type, and operator payloads", async () => {
    await signInAs("Ada");
    const bad = await collection.POST(
      req("/api/projects", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{",
      }),
      noParams,
    );
    expect(bad.status).toBe(400);
    const text = await collection.POST(
      req("/api/projects", {
        method: "POST",
        headers: { "content-type": "text/plain" },
        body: "x",
      }),
      noParams,
    );
    expect(text.status).toBe(400);
    const op = await create("x", { name: { $gt: "" } });
    expect(op.status).toBe(400);
  });

  it("returns 409 PROJECT_LIMIT_REACHED at the limit", async () => {
    await signInAs("Ada", MAX_PROJECTS_PER_USER);
    const res = await create();
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatchObject({
      code: "PROJECT_LIMIT_REACHED",
      details: { limit: MAX_PROJECTS_PER_USER },
    });
  });

  it("handles concurrent POSTs at the limit boundary", async () => {
    const ada = await signInAs("Ada", MAX_PROJECTS_PER_USER - 3);
    const statuses = (await Promise.all(Array.from({ length: 12 }, (_, i) => create(`R${i}`)))).map(
      (r) => r.status,
    );
    expect(statuses.filter((s) => s === 201)).toHaveLength(3);
    expect(statuses.filter((s) => s === 409)).toHaveLength(9);
    expect((await User.findById(ada).lean())?.projectCount).toBe(MAX_PROJECTS_PER_USER);
  });
});

describe("list, read, update, rename, duplicate, delete, restore", () => {
  it("runs the full lifecycle through the API", async () => {
    await signInAs("Ada");
    const { project } = await (await create("Alpha")).json();
    const id = project.id as string;

    const list = await (
      await collection.GET(req("/api/projects?sort=name&limit=10"), noParams)
    ).json();
    expect(list.items.map((p: { id: string }) => p.id)).toEqual([id]);
    expect(list.quota).toEqual({ used: 1, limit: MAX_PROJECTS_PER_USER });

    expect((await item.GET(req(`/api/projects/${id}`), ctx(id))).status).toBe(200);

    const patched = await item.PATCH(
      req(`/api/projects/${id}`, {
        method: "PATCH",
        json: { description: "notes", backgroundColor: "#000000" },
      }),
      ctx(id),
    );
    expect((await patched.json()).project).toMatchObject({
      description: "notes",
      backgroundColor: "#000000",
    });

    const renamed = await rename.POST(
      req(`/api/projects/${id}/rename`, { method: "POST", json: { name: "Beta" } }),
      ctx(id),
    );
    expect((await renamed.json()).project.name).toBe("Beta");

    const dup = await duplicate.POST(
      req(`/api/projects/${id}/duplicate`, { method: "POST" }),
      ctx(id),
    );
    expect(dup.status).toBe(201);
    expect((await dup.json()).project.name).toBe("Beta (copy)");

    expect(
      (await open.POST(req(`/api/projects/${id}/open`, { method: "POST" }), ctx(id))).status,
    ).toBe(204);

    expect(
      (await item.DELETE(req(`/api/projects/${id}`, { method: "DELETE" }), ctx(id))).status,
    ).toBe(204);
    expect((await item.GET(req(`/api/projects/${id}`), ctx(id))).status).toBe(404);
    const trash = await (await collection.GET(req("/api/projects?scope=trash"), noParams)).json();
    expect(trash.items.map((p: { id: string }) => p.id)).toEqual([id]);

    const restored = await restore.POST(
      req(`/api/projects/${id}/restore`, { method: "POST" }),
      ctx(id),
    );
    expect((await restored.json()).project.deletedAt).toBeNull();

    await item.DELETE(req(`/api/projects/${id}`, { method: "DELETE" }), ctx(id));
    const purge = await item.DELETE(
      req(`/api/projects/${id}?permanent=true`, { method: "DELETE" }),
      ctx(id),
    );
    expect(purge.status).toBe(204);
    const after = await (await collection.GET(req("/api/projects?scope=trash"), noParams)).json();
    expect(after.items).toHaveLength(0);
  });

  it("paginates via nextCursor and rejects bad query params", async () => {
    await signInAs("Ada");
    for (let i = 0; i < 7; i++) await create(`P${i}`);
    const first = await (await collection.GET(req("/api/projects?limit=4"), noParams)).json();
    expect(first.items).toHaveLength(4);
    const second = await (
      await collection.GET(req(`/api/projects?limit=4&cursor=${first.nextCursor}`), noParams)
    ).json();
    expect(second.items).toHaveLength(3);
    expect(second.nextCursor).toBeNull();
    expect((await collection.GET(req("/api/projects?limit=0"), noParams)).status).toBe(400);
    expect((await collection.GET(req("/api/projects?sort=evil"), noParams)).status).toBe(400);
    expect((await collection.GET(req("/api/projects?cursor=garbage"), noParams)).status).toBe(400);
  });
});

describe("ownership and authorization", () => {
  it("returns 404 for other users' projects on every endpoint (no existence leak)", async () => {
    await signInAs("Ada");
    const { project } = await (await create("Ada's")).json();
    const id = project.id as string;
    await signInAs("Mallory");
    const responses = await Promise.all([
      item.GET(req(`/api/projects/${id}`), ctx(id)),
      item.PATCH(req(`/api/projects/${id}`, { method: "PATCH", json: { name: "pwned" } }), ctx(id)),
      item.DELETE(req(`/api/projects/${id}`, { method: "DELETE" }), ctx(id)),
      rename.POST(
        req(`/api/projects/${id}/rename`, { method: "POST", json: { name: "x" } }),
        ctx(id),
      ),
      duplicate.POST(req(`/api/projects/${id}/duplicate`, { method: "POST" }), ctx(id)),
      restore.POST(req(`/api/projects/${id}/restore`, { method: "POST" }), ctx(id)),
      open.POST(req(`/api/projects/${id}/open`, { method: "POST" }), ctx(id)),
      thumb.GET(req(`/api/projects/${id}/thumbnail`), ctx(id)),
    ]);
    expect(responses.map((r) => r.status)).toEqual(Array(8).fill(404));
    const list = await (await collection.GET(req("/api/projects"), noParams)).json();
    expect(list.items).toHaveLength(0);
  });

  it("returns 404 for malformed ids rather than 500", async () => {
    await signInAs("Ada");
    for (const id of ["nope", '{"$ne":null}', "zzzzzzzzzzzzzzzzzzzzzzzz"]) {
      expect((await item.GET(req(`/api/projects/${id}`), ctx(id))).status).toBe(404);
    }
  });
});

describe("thumbnail endpoint", () => {
  it("uploads and streams with safe headers and ETag revalidation", async () => {
    await signInAs("Ada");
    const { project } = await (await create()).json();
    const id = project.id as string;

    const bad = await thumb.PUT(
      req(`/api/projects/${id}/thumbnail`, {
        method: "PUT",
        body: "<svg/>",
        headers: { "content-type": "image/svg+xml" },
      }),
      ctx(id),
    );
    expect(bad.status).toBe(400);

    const put = await thumb.PUT(
      req(`/api/projects/${id}/thumbnail`, {
        method: "PUT",
        body: PNG_BYTES,
        headers: { "content-type": "image/png" },
      }),
      ctx(id),
    );
    expect(put.status).toBe(200);

    const got = await thumb.GET(req(`/api/projects/${id}/thumbnail`), ctx(id));
    expect(got.status).toBe(200);
    expect(got.headers.get("content-type")).toBe("image/png");
    expect(got.headers.get("x-content-type-options")).toBe("nosniff");
    expect(got.headers.get("cache-control")).toContain("private");
    expect(new Uint8Array(await got.arrayBuffer())).toEqual(PNG_BYTES);

    const etag = got.headers.get("etag")!;
    const cached = await thumb.GET(
      req(`/api/projects/${id}/thumbnail`, { headers: { "if-none-match": etag } }),
      ctx(id),
    );
    expect(cached.status).toBe(304);
  });
});
