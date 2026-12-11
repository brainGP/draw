import { describe, expect, it, vi } from "vitest";
import { readBodyLimited } from "@/lib/api/body";
import { ApiError } from "@/lib/api/errors";
import { countingStream, streamingRequest } from "./helpers/streams";

// route.ts imports the session module (Auth.js); readJson itself needs neither.
vi.mock("@/lib/auth/session", () => ({ getCurrentUser: async () => null }));
vi.mock("next/server", () => ({ connection: async () => {} }));
const { readJson } = await import("@/lib/api/route");

/** F4: request bodies are size-limited while streaming; Content-Length is never trusted. */

const URL_ = "http://localhost:3000/x";
const LIMIT = 64 * 1024;

async function errorOf(p: Promise<unknown>) {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(ApiError);
  return err as ApiError;
}

describe("readBodyLimited", () => {
  it("rejects a declared oversized body before reading any of it (valid Content-Length)", async () => {
    const { stream, stats } = countingStream(LIMIT * 4);
    const req = streamingRequest(URL_, stream, { "content-length": String(LIMIT * 4) });
    const err = await errorOf(readBodyLimited(req, LIMIT));
    expect(err.status).toBe(413);
    expect(err.code).toBe("PAYLOAD_TOO_LARGE");
    expect(stats.produced).toBeLessThanOrEqual(16 * 1024); // at most the stream's first prefetch
  });

  it("stops reading an oversized body with no Content-Length (chunked)", async () => {
    const { stream, stats } = countingStream(10 * 1024 * 1024); // 10 MiB offered
    const req = streamingRequest(URL_, stream);
    expect(req.headers.get("content-length")).toBeNull();
    const err = await errorOf(readBodyLimited(req, LIMIT));
    expect(err.status).toBe(413);
    // Only about the limit was pulled, not the 10 MiB, and the stream was cancelled.
    expect(stats.produced).toBeLessThanOrEqual(LIMIT + 2 * 16 * 1024);
    expect(stats.cancelled).toBe(true);
  });

  it("is not fooled by a Content-Length smaller than the real body", async () => {
    const { stream, stats } = countingStream(LIMIT * 8);
    const req = streamingRequest(URL_, stream, { "content-length": "10" });
    const err = await errorOf(readBodyLimited(req, LIMIT));
    expect(err.status).toBe(413);
    expect(stats.produced).toBeLessThan(LIMIT * 8);
  });

  it("accepts a body of exactly the maximum size, with and without Content-Length", async () => {
    const a = await readBodyLimited(streamingRequest(URL_, countingStream(LIMIT).stream), LIMIT);
    expect(a.byteLength).toBe(LIMIT);
    expect(a.every((b) => b === 0x41)).toBe(true);
    const b = await readBodyLimited(
      streamingRequest(URL_, countingStream(LIMIT).stream, { "content-length": String(LIMIT) }),
      LIMIT,
    );
    expect(b.byteLength).toBe(LIMIT);
    // One byte more is rejected.
    const err = await errorOf(
      readBodyLimited(streamingRequest(URL_, countingStream(LIMIT + 1).stream), LIMIT),
    );
    expect(err.status).toBe(413);
  });

  it("rejects malformed Content-Length headers with 400", async () => {
    for (const bad of ["abc", "-1", "1e9", "12 34"]) {
      const req = streamingRequest(URL_, countingStream(10).stream, { "content-length": bad });
      const err = await errorOf(readBodyLimited(req, LIMIT));
      expect(err.status, bad).toBe(400);
    }
  });

  it("returns an empty array for a request without a body", async () => {
    const out = await readBodyLimited(new Request(URL_, { method: "POST" }), LIMIT);
    expect(out.byteLength).toBe(0);
  });
});

describe("readJson", () => {
  const json = (body: string | ReadableStream<Uint8Array>, headers: Record<string, string> = {}) =>
    new Request(URL_, {
      method: "POST",
      body,
      headers: { "content-type": "application/json", ...headers },
      duplex: "half",
    } as RequestInit);

  it("parses normal valid JSON", async () => {
    expect(await readJson(json('{"name":"Ünïcode ✓","n":1}'))).toEqual({ name: "Ünïcode ✓", n: 1 });
    expect(await readJson(json(""))).toBeUndefined();
  });

  it("rejects malformed JSON within the limit with 400", async () => {
    const err = await errorOf(readJson(json('{"name": ')));
    expect(err.status).toBe(400);
    expect(err.message).toBe("Malformed JSON");
  });

  it("rejects invalid UTF-8 with 400", async () => {
    const bytes = new Uint8Array([0x7b, 0x22, 0xff, 0xfe, 0x22, 0x7d]);
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(bytes);
        c.close();
      },
    });
    expect((await errorOf(readJson(json(stream)))).status).toBe(400);
  });

  it("limits by bytes, not characters, and without trusting Content-Length", async () => {
    // 600k three-byte characters = 1.8 MB, but only 600k UTF-16 code units.
    const big = JSON.stringify({ s: "€".repeat(600_000) });
    expect((await errorOf(readJson(json(big)))).status).toBe(413);
    const { stream } = countingStream(5 * 1024 * 1024, 16 * 1024, 0x20);
    expect((await errorOf(readJson(json(stream, { "content-length": "2" })))).status).toBe(413);
  });

  it("requires a JSON content type", async () => {
    const req = new Request(URL_, { method: "POST", body: "{}" });
    expect((await errorOf(readJson(req))).status).toBe(400);
  });
});
