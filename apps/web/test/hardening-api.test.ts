import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import mongoose, { Types } from "mongoose";
import type { CurrentUser } from "@/lib/auth/session";
import { THUMBNAIL_MAX_BYTES } from "@/lib/projects/constants";
import { projectCreateLimiter, thumbnailUploadLimiter } from "@/lib/api/rate-limit";
import { storage } from "@/lib/storage";
import { Project } from "@/models/Project";
import { makeUser, PNG_BYTES, startReplSet } from "./helpers/replset";
import { countingStream, streamingRequest } from "./helpers/streams";

/**
 * Route-level regression tests for the Phase 2 hardening (F3, F4, F7), through the real
 * handlers. Only the session lookup is replaced.
 */
const currentUser = vi.hoisted(() => ({ value: null as CurrentUser | null }));
vi.mock("@/lib/auth/session", () => ({
  getCurrentUser: async () => currentUser.value,
  requireUser: async () => currentUser.value,
}));
vi.mock("next/server", async (orig) => ({
  ...(await orig<typeof import("next/server")>()),
  connection: async () => {},
}));

const collection = await import("@/app/api/projects/route");
const item = await import("@/app/api/projects/[id]/route");
const thumb = await import("@/app/api/projects/[id]/thumbnail/route");

const ORIGIN = "http://localhost:3000";
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const noParams = { params: Promise.resolve({}) } as never;
const mutationHeaders = { host: "localhost:3000", origin: ORIGIN };

let db: Awaited<ReturnType<typeof startReplSet>>;
beforeAll(async () => (db = await startReplSet("hardening_api_test")));
afterAll(async () => db?.stop());
beforeEach(async () => {
  await db.reset();
  currentUser.value = null;
  thumbnailUploadLimiter.reset();
  projectCreateLimiter.reset();
});

async function signInAs(name: string) {
  const id = await makeUser(name);
  currentUser.value = { id, name, email: `${name}@example.com`, image: null, username: null };
  return id;
}

async function createViaApi(name: string) {
  const res = await collection.POST(
    new Request(`${ORIGIN}/api/projects`, {
      method: "POST",
      headers: { ...mutationHeaders, "content-type": "application/json" },
      body: JSON.stringify({ name, canvasWidth: 640, canvasHeight: 480 }),
    }),
    noParams,
  );
  expect(res.status).toBe(201);
  return (await res.json()).project.id as string;
}

const list = (qs: string) =>
  collection.GET(
    new Request(`${ORIGIN}/api/projects?${qs}`, { headers: { host: "localhost:3000" } }),
    noParams,
  );

async function expectSafe400(res: Response) {
  expect(res.status).toBe(400);
  const body = await res.json();
  expect(body.error.code).toBe("BAD_REQUEST");
  expect(body.error.requestId).toBeTruthy();
  const text = JSON.stringify(body);
  for (const leak of ["CastError", "Cast to", "stack", "at ", "mongoose", "ObjectId"]) {
    expect(text).not.toContain(leak);
  }
}

describe("F3: list page tokens at the API", () => {
  it("valid tokens page normally; malformed, altered, forged and foreign tokens are safe 400s", async () => {
    const ada = await signInAs("Ada");
    for (let i = 0; i < 5; i++) await createViaApi(`P${i}`);
    const first = await (await list("limit=2")).json();
    expect(first.items).toHaveLength(2);
    const next = await list(`limit=2&cursor=${first.nextCursor}`);
    expect(next.status).toBe(200);
    expect((await next.json()).items).toHaveLength(2);

    const [payload, sig] = (first.nextCursor as string).split(".");
    const forgedPayload = Buffer.from(
      JSON.stringify({ s: "updated", v: "not-a-date", id: "0".repeat(24) }),
    ).toString("base64url");
    for (const bad of [
      "garbage",
      `${payload}`, // signature stripped
      `${forgedPayload}.${sig}`, // altered payload
      `${payload}.${"A".repeat(22)}`, // invalid signature
      Buffer.from(JSON.stringify({ v: "abc", id: "0".repeat(24) })).toString("base64url"), // old format
    ]) {
      await expectSafe400(await list(`limit=2&cursor=${encodeURIComponent(bad)}`));
    }
    // Same token with a different sort, or by another user.
    await expectSafe400(await list(`limit=2&sort=name&cursor=${first.nextCursor}`));
    await signInAs("Bob");
    await expectSafe400(await list(`limit=2&cursor=${first.nextCursor}`));
    expect(ada).toBeTruthy();
  });

  it("maps cast failures to a generic 400 instead of a 500", async () => {
    await signInAs("Ada");
    const id = await createViaApi("Canvas");
    // A type the schema can't cast reaches Mongoose only through a programming error; the
    // route wrapper still turns it into a safe 400. Simulate one.
    const spy = vi.spyOn(Project, "findById").mockImplementationOnce(() => {
      throw new mongoose.Error.CastError("ObjectId", "x", "_id");
    });
    await expectSafe400(await item.GET(new Request(`${ORIGIN}/api/projects/${id}`), ctx(id)));
    spy.mockRestore();
  });
});

describe("F4: request body limits at the API", () => {
  const putThumb = (
    id: string,
    stream: ReadableStream<Uint8Array>,
    headers: Record<string, string> = {},
  ) =>
    thumb.PUT(
      streamingRequest(`${ORIGIN}/api/projects/${id}/thumbnail`, stream, {
        ...mutationHeaders,
        "content-type": "image/png",
        ...headers,
      }),
      ctx(id),
    );

  it("rejects oversized thumbnail uploads (declared, chunked, misleading) and stores nothing", async () => {
    await signInAs("Ada");
    const id = await createViaApi("Canvas");
    const cases: [string, Record<string, string>][] = [
      ["declared", { "content-length": String(THUMBNAIL_MAX_BYTES + 1) }],
      ["chunked", {}],
      ["misleading", { "content-length": "100" }],
    ];
    for (const [label, headers] of cases) {
      const { stream, stats } = countingStream(8 * 1024 * 1024);
      const res = await putThumb(id, stream, headers);
      expect(res.status, label).toBe(413);
      expect((await res.json()).error.code).toBe("PAYLOAD_TOO_LARGE");
      expect(stats.produced, label).toBeLessThan(THUMBNAIL_MAX_BYTES + 64 * 1024);
    }
    expect(await storage.listByProject("thumbnails", id)).toEqual([]);
    expect((await Project.findById(id).lean())!.thumbnailFileId).toBeNull();
  });

  it("accepts a valid upload and rejects a malformed Content-Length", async () => {
    await signInAs("Ada");
    const id = await createViaApi("Canvas");
    const ok = await thumb.PUT(
      new Request(`${ORIGIN}/api/projects/${id}/thumbnail`, {
        method: "PUT",
        headers: { ...mutationHeaders, "content-type": "image/png" },
        body: PNG_BYTES,
      }),
      ctx(id),
    );
    expect(ok.status).toBe(200);
    const bad = await putThumb(id, countingStream(10).stream, { "content-length": "ten" });
    expect(bad.status).toBe(400);
    expect(await storage.listByProject("thumbnails", id)).toHaveLength(1);
  });

  it("does not read a body from users who can't edit the project", async () => {
    const ada = await signInAs("Ada");
    const id = await createViaApi("Canvas");
    const vi_ = await signInAs("Vi");
    await Project.updateOne(
      { _id: id },
      {
        $push: { collaborators: { userId: vi_, role: "viewer", addedBy: new Types.ObjectId(ada) } },
      },
    );
    const { stream, stats } = countingStream(200 * 1024);
    const res = await putThumb(id, stream);
    expect(res.status).toBe(403);
    expect(stats.produced).toBeLessThanOrEqual(16 * 1024); // at most a prefetch, never read
  });

  it("limits JSON bodies while streaming", async () => {
    await signInAs("Ada");
    const { stream } = countingStream(5 * 1024 * 1024, 64 * 1024, 0x20);
    const res = await collection.POST(
      streamingRequest(
        `${ORIGIN}/api/projects`,
        stream,
        {
          ...mutationHeaders,
          "content-type": "application/json",
        },
        "POST",
      ),
      noParams,
    );
    expect(res.status).toBe(413);
    expect(await Project.countDocuments()).toBe(0);
  });
});

describe("F7: trashed thumbnails at the API", () => {
  it("collaborators get 404 for a trashed project's thumbnail; the owner still gets it", async () => {
    const ada = await signInAs("Ada");
    const id = await createViaApi("Canvas");
    await thumb.PUT(
      new Request(`${ORIGIN}/api/projects/${id}/thumbnail`, {
        method: "PUT",
        headers: { ...mutationHeaders, "content-type": "image/png" },
        body: PNG_BYTES,
      }),
      ctx(id),
    );
    const del = await item.DELETE(
      new Request(`${ORIGIN}/api/projects/${id}`, { method: "DELETE", headers: mutationHeaders }),
      ctx(id),
    );
    expect(del.status).toBe(204);
    expect(
      (await thumb.GET(new Request(`${ORIGIN}/api/projects/${id}/thumbnail`), ctx(id))).status,
    ).toBe(200);

    const vi_ = await signInAs("Vi");
    await Project.updateOne(
      { _id: id },
      {
        $push: { collaborators: { userId: vi_, role: "viewer", addedBy: new Types.ObjectId(ada) } },
      },
    );
    expect(
      (await thumb.GET(new Request(`${ORIGIN}/api/projects/${id}/thumbnail`), ctx(id))).status,
    ).toBe(404);
    expect((await item.GET(new Request(`${ORIGIN}/api/projects/${id}`), ctx(id))).status).toBe(404);
  });
});

describe("rate limits (per instance)", () => {
  it("stops a thumbnail upload loop with 429 + Retry-After, before reading the body", async () => {
    await signInAs("Ada");
    const id = await createViaApi("Canvas");
    const put = () =>
      thumb.PUT(
        new Request(`${ORIGIN}/api/projects/${id}/thumbnail`, {
          method: "PUT",
          headers: { ...mutationHeaders, "content-type": "image/png" },
          body: PNG_BYTES,
        }),
        ctx(id),
      );
    for (let i = 0; i < 30; i++) expect((await put()).status).toBe(200);
    const body = countingStream(64 * 1024);
    const limited = await thumb.PUT(
      streamingRequest(`${ORIGIN}/api/projects/${id}/thumbnail`, body.stream, {
        ...mutationHeaders,
        "content-type": "image/png",
      }),
      ctx(id),
    );
    expect(limited.status).toBe(429);
    expect(body.stats.produced).toBeLessThanOrEqual(16 * 1024); // at most the first pulled chunk
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(await storage.listByProject("thumbnails", id)).toHaveLength(1);
  });

  it("stops a project-create loop with 429", async () => {
    const id = await signInAs("Ada");
    const { setBillingSnapshot } = await import("@/lib/billing/gate");
    await setBillingSnapshot(new Types.ObjectId(id), {
      plan: "pro_monthly",
      proUntil: new Date(Date.now() + 86_400_000),
    });
    for (let i = 0; i < 30; i++) await createViaApi(`C${i}`);
    const res = await collection.POST(
      new Request(`${ORIGIN}/api/projects`, {
        method: "POST",
        headers: { ...mutationHeaders, "content-type": "application/json" },
        body: JSON.stringify({ name: "One too many", canvasWidth: 640, canvasHeight: 480 }),
      }),
      noParams,
    );
    expect(res.status).toBe(429);
    expect(await Project.countDocuments()).toBe(30);
  });
});
