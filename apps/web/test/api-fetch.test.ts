import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { apiFetch, retryDelay } from "@/lib/api/api-fetch";
import { ApiError } from "@/lib/api/errors";

const schema = z.object({ ok: z.boolean() });
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
const noSleep = async () => {};

describe("apiFetch", () => {
  it("returns schema-validated data", async () => {
    const fetchImpl = vi.fn(async () => json({ ok: true }));
    await expect(apiFetch("/api/x", { schema, fetchImpl })).resolves.toEqual({ ok: true });
    expect(fetchImpl).toHaveBeenCalledWith(
      "/api/x",
      expect.objectContaining({ credentials: "same-origin" }),
    );
  });

  it("throws BAD_RESPONSE when the response does not match the schema", async () => {
    const fetchImpl = vi.fn(async () => json({ nope: 1 }));
    await expect(apiFetch("/api/x", { schema, fetchImpl })).rejects.toMatchObject({
      code: "BAD_RESPONSE",
    });
  });

  it("maps the error envelope to ApiError and never retries 4xx", async () => {
    const fetchImpl = vi.fn(async () =>
      json({ error: { code: "NOT_FOUND", message: "Not found" } }, 404),
    );
    const err = await apiFetch("/api/x", { schema, fetchImpl, sleep: noSleep }).catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 404, code: "NOT_FOUND" });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("retries GET on 503 and network errors, then succeeds", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(json({}, 503))
      .mockResolvedValueOnce(json({ ok: true }));
    await expect(apiFetch("/api/x", { schema, fetchImpl, sleep: noSleep })).resolves.toEqual({
      ok: true,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("gives up after the retry budget with a NETWORK error", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockRejectedValue(new TypeError("offline"));
    await expect(
      apiFetch("/api/x", { schema, fetchImpl, sleep: noSleep, retries: 2 }),
    ).rejects.toMatchObject({
      code: "NETWORK",
    });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("does not retry mutations without an idempotency key", async () => {
    const fetchImpl = vi.fn(async () => json({}, 503));
    await expect(
      apiFetch("/api/x", { schema, method: "POST", body: {}, fetchImpl, sleep: noSleep }),
    ).rejects.toMatchObject({ status: 503 });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("retries mutations that carry an idempotency key", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json({}, 502))
      .mockResolvedValueOnce(json({ ok: true }));
    await apiFetch("/api/x", {
      schema,
      method: "POST",
      body: {},
      idempotencyKey: "k1",
      fetchImpl,
      sleep: noSleep,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("reports ABORTED when the caller cancels", async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new DOMException("aborted", "AbortError"));
    await expect(
      apiFetch("/api/x", { schema, fetchImpl, signal: ctrl.signal }),
    ).rejects.toMatchObject({
      code: "ABORTED",
    });
  });

  it("honours Retry-After and caps backoff", () => {
    expect(retryDelay(0, "2")).toBe(2000);
    for (let a = 0; a < 10; a++) expect(retryDelay(a)).toBeLessThanOrEqual(4000);
  });
});
