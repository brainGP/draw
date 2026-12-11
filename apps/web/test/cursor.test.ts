import { describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api/errors";
import { decodeCursor, encodeCursor } from "@/lib/projects/cursor";

/** F3: page tokens are signed, bound to user and sort, and every bad token is a safe 400. */

const ADA = "a".repeat(24);
const BOB = "b".repeat(24);
const ID = "0123456789abcdef01234567";

function expect400(fn: () => unknown) {
  let err: unknown;
  try {
    fn();
  } catch (e) {
    err = e;
  }
  expect(err).toBeInstanceOf(ApiError);
  expect((err as ApiError).status).toBe(400);
  expect((err as ApiError).message).toBe("Invalid page token"); // never internal details
}

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");

describe("list page tokens", () => {
  it("round-trips valid tokens for each sort", () => {
    const t1 = encodeCursor({ s: "updated", v: 1_797_000_000_000, id: ID }, ADA);
    expect(decodeCursor(t1, "updated", ADA)).toEqual({
      s: "updated",
      v: 1_797_000_000_000,
      id: ID,
    });
    const t2 = encodeCursor({ s: "name", v: "Café (copy)", id: ID }, ADA);
    expect(decodeCursor(t2, "name", ADA)?.v).toBe("Café (copy)");
    expect(decodeCursor(undefined, "name", ADA)).toBeNull();
    expect(decodeCursor("", "name", ADA)).toBeNull();
  });

  it("rejects malformed and invalidly encoded tokens", () => {
    for (const bad of [
      "garbage",
      "not-base64-json",
      ".",
      "a.b",
      "%%%.%%%%%%%%%%%%%%%%%%%%%%",
      "x".repeat(600),
      `${b64({ s: "updated", v: 1, id: ID })}`, // unsigned (the old Phase 2 format)
    ]) {
      expect400(() => decodeCursor(bad, "updated", ADA));
    }
  });

  it("rejects altered payloads (signature no longer matches)", () => {
    const token = encodeCursor({ s: "updated", v: 1000, id: ID }, ADA);
    const [, sig] = token.split(".");
    const altered = `${b64({ s: "updated", v: 999_999, id: ID })}.${sig}`;
    expect400(() => decodeCursor(altered, "updated", ADA));
    const injected = `${b64({ s: "updated", v: { $gt: 0 }, id: ID })}.${sig}`;
    expect400(() => decodeCursor(injected, "updated", ADA));
  });

  it("rejects invalid signatures, and tokens issued to another user", () => {
    const token = encodeCursor({ s: "updated", v: 1000, id: ID }, ADA);
    const [payload, sig] = token.split(".");
    const flipped = sig[0] === "A" ? `B${sig.slice(1)}` : `A${sig.slice(1)}`;
    expect400(() => decodeCursor(`${payload}.${flipped}`, "updated", ADA));
    expect400(() => decodeCursor(token, "updated", BOB));
  });

  it("rejects a token used with a different sort, or whose value type doesn't fit the sort", () => {
    const byName = encodeCursor({ s: "name", v: "Apple", id: ID }, ADA);
    expect400(() => decodeCursor(byName, "updated", ADA));
    // Correctly signed, but a string where a timestamp is required (the old 500).
    const wrongType = encodeCursor({ s: "updated", v: "abc", id: ID }, ADA);
    expect400(() => decodeCursor(wrongType, "updated", ADA));
    const wrongType2 = encodeCursor({ s: "name", v: 5, id: ID }, ADA);
    expect400(() => decodeCursor(wrongType2, "name", ADA));
  });
});
